import { spawn } from 'child_process'
import { GIT_ENV } from './exec'

/**
 * One `git cat-file --batch-check` and one `git cat-file --batch` process
 * serving many object reads (#252).
 *
 * Spawning git is the whole cost of reading a small blob, and on macOS the
 * `/usr/bin/git` shim makes every spawn far dearer than the read itself. A
 * reader answers its requests in order over two long-lived pipes instead, so
 * a page of review entries costs two processes, not four per entry.
 *
 * Output is parsed as bytes, never decoded: blob contents are arbitrary
 * binary and their length comes from the header, not from a delimiter.
 */

export type BatchRecord =
  | { kind: 'missing'; name: string }
  | { kind: 'object'; objectId: string; type: string; size: number; content: Buffer | null }

const LF = 0x0a

/**
 * Incremental parser for cat-file batch output. In `check` mode every record
 * is one header line; in `contents` mode a found object's header is followed
 * by exactly `size` bytes and a newline.
 */
export class CatFileBatchParser {
  private buffer: Buffer = Buffer.alloc(0)
  /** Chunks of a large body still arriving, joined once it is complete. */
  private deferred: Buffer[] = []
  private deferredLength = 0
  private pending: { objectId: string; type: string; size: number } | null = null

  constructor(private readonly contents: boolean) {}

  push(chunk: Buffer): BatchRecord[] {
    if (
      this.pending &&
      this.buffer.length + this.deferredLength + chunk.length <= this.pending.size
    ) {
      this.deferred.push(chunk)
      this.deferredLength += chunk.length
      return []
    }
    const parts = [this.buffer, ...this.deferred, chunk].filter((part) => part.length)
    this.buffer = parts.length === 1 ? parts[0] : Buffer.concat(parts)
    this.deferred = []
    this.deferredLength = 0
    const records: BatchRecord[] = []
    while (true) {
      if (this.pending) {
        const { size } = this.pending
        if (this.buffer.length < size + 1) break
        if (this.buffer[size] !== LF) throw new Error('Malformed git cat-file batch output.')
        records.push({ kind: 'object', ...this.pending, content: this.buffer.subarray(0, size) })
        this.buffer = this.buffer.subarray(size + 1)
        this.pending = null
        continue
      }
      const end = this.buffer.indexOf(LF)
      if (end < 0) break
      const line = this.buffer.subarray(0, end).toString('utf8')
      this.buffer = this.buffer.subarray(end + 1)
      records.push(...this.header(line))
    }
    return records
  }

  private header(line: string): BatchRecord[] {
    // "<name> missing" / "<name> ambiguous" echo the request as written.
    const notFound = /^(.*) (missing|ambiguous)$/.exec(line)
    if (notFound) return [{ kind: 'missing', name: notFound[1] }]
    const match = /^([0-9a-f]+) (\S+) (\d+)$/.exec(line)
    if (!match) throw new Error('Malformed git cat-file batch output.')
    const object = { objectId: match[1], type: match[2], size: Number(match[3]) }
    if (!Number.isSafeInteger(object.size)) throw new Error('Malformed git cat-file batch output.')
    if (!this.contents) return [{ kind: 'object', ...object, content: null }]
    this.pending = object
    return []
  }
}

type Waiter = { resolve: (record: BatchRecord) => void; reject: (error: Error) => void }

/** One cat-file batch process answering requests strictly in order. */
class BatchProcess {
  private readonly waiters: Waiter[] = []
  private failure: Error | null = null
  private readonly child

  constructor(cwd: string, contents: boolean) {
    this.child = spawn(
      'git',
      ['--no-replace-objects', 'cat-file', contents ? '--batch' : '--batch-check'],
      { cwd, stdio: ['pipe', 'pipe', 'ignore'], env: GIT_ENV }
    )
    const parser = new CatFileBatchParser(contents)
    this.child.stdin.on('error', () => {}) // EPIPE after an early exit surfaces via 'close'
    this.child.stdout.on('data', (chunk: Buffer) => {
      let records: BatchRecord[]
      try {
        records = parser.push(chunk)
      } catch (error) {
        this.fail(error as Error)
        this.child.kill()
        return
      }
      for (const record of records) this.waiters.shift()?.resolve(record)
    })
    this.child.on('error', (error) => this.fail(error))
    this.child.on('close', () => this.fail(new Error('git cat-file exited before answering.')))
  }

  request(name: string): Promise<BatchRecord> {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject })
      this.child.stdin.write(`${name}\n`)
    })
  }

  close(): void {
    this.child.stdin.end()
    if (this.waiters.length) this.child.kill()
  }

  private fail(error: Error): void {
    this.failure ??= error
    for (const waiter of this.waiters.splice(0)) waiter.reject(this.failure)
  }
}

export interface ObjectReader {
  /**
   * Type and size of an object, like `git cat-file -s`; null when git answers
   * that it does not exist. Rejects when git cannot answer at all.
   */
  info(objectId: string): Promise<{ type: string; size: number } | null>
  /**
   * The blob an object peels to, like `git cat-file blob`. Null only for an
   * answer from git: the object does not peel to a blob, or that blob is
   * larger than `maxBytes` (checked first, so it is never buffered). Rejects
   * when git cannot answer at all: the process failed to start, died, or
   * wrote output that does not frame, or the reader is closed.
   */
  blob(objectId: string, maxBytes: number): Promise<Buffer | null>
  close(): void
}

/** Open a reader whose processes start on first use. Always `close()` it. */
export function openObjectReader(cwd: string): ObjectReader {
  let check: BatchProcess | null = null
  let contents: BatchProcess | null = null
  // A read still in flight when its caller gave up must not start a process
  // that nothing will close.
  let closed = false
  const checked = (name: string): Promise<BatchRecord> => {
    if (closed) return Promise.reject(new Error('The object reader is closed.'))
    check ??= new BatchProcess(cwd, false)
    return check.request(name)
  }
  return {
    async info(objectId) {
      const record = await checked(objectId)
      return record.kind === 'object' ? { type: record.type, size: record.size } : null
    },
    async blob(objectId, maxBytes) {
      const name = `${objectId}^{blob}`
      // Size the peeled blob before asking for its bytes: --batch would
      // stream an oversized object whole.
      const sized = await checked(name)
      if (sized.kind !== 'object' || sized.type !== 'blob' || sized.size > maxBytes) return null
      if (closed) throw new Error('The object reader is closed.')
      contents ??= new BatchProcess(cwd, true)
      const record = await contents.request(name)
      // Objects are immutable, so this repeats the answer above.
      if (record.kind !== 'object' || record.type !== 'blob' || record.size > maxBytes) return null
      // Copy out of the shared stream buffer so a retained blob does not pin it.
      return Buffer.from(record.content!)
    },
    close() {
      closed = true
      check?.close()
      contents?.close()
    }
  }
}
