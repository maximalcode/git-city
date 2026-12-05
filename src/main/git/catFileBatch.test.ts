import { rm } from 'fs/promises'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { CatFileBatchParser, openObjectReader } from './catFileBatch'
import { makeTempRepo } from './fixtures'

const oid = 'a'.repeat(40)

describe('CatFileBatchParser', () => {
  it('reads binary bodies by length, whatever bytes they contain', () => {
    const body = Buffer.from([0, 0x0a, 0xff, 0x0a, 0x0a, 0x20])
    const missing = `${'b'.repeat(40)}^{blob}`
    const stream = Buffer.concat([
      Buffer.from(`${oid} blob ${body.length}\n`),
      body,
      Buffer.from(`\n${missing} missing\n${oid} blob 0\n\n`)
    ])
    const expected = [
      { kind: 'object', objectId: oid, type: 'blob', size: body.length, content: body },
      { kind: 'missing', name: missing },
      { kind: 'object', objectId: oid, type: 'blob', size: 0, content: Buffer.alloc(0) }
    ]
    expect(new CatFileBatchParser(true).push(stream)).toEqual(expected)
    // The same stream delivered one byte at a time parses identically.
    const parser = new CatFileBatchParser(true)
    const records = [...stream].flatMap((byte) => parser.push(Buffer.from([byte])))
    expect(records).toEqual(expected)
  })

  it('treats every check-mode line as a whole record', () => {
    const parser = new CatFileBatchParser(false)
    expect(parser.push(Buffer.from(`${oid} tree 12\n${oid} mis`))).toEqual([
      { kind: 'object', objectId: oid, type: 'tree', size: 12, content: null }
    ])
    expect(parser.push(Buffer.from('sing\n'))).toEqual([{ kind: 'missing', name: oid }])
  })

  it('refuses output that does not frame', () => {
    expect(() => new CatFileBatchParser(true).push(Buffer.from(`${oid} blob 2\nabc`))).toThrow(
      'Malformed'
    )
    expect(() => new CatFileBatchParser(false).push(Buffer.from('fatal: nope\n'))).toThrow(
      'Malformed'
    )
  })
})

describe('openObjectReader', () => {
  const repo = makeTempRepo('git-city-catfile-')
  afterAll(() => rm(repo.path, { recursive: true, force: true }))

  it('answers interleaved info and blob reads like the per-object commands', async () => {
    const binary = Buffer.from([0x00, 0x0a, 0xc3, 0x28, 0x0a])
    writeFileSync(join(repo.path, 'bin.dat'), binary)
    repo.write('text.txt', 'line one\nline two\n')
    repo.write('empty.txt', '')
    repo.commitAll('objects')
    const id = (spec: string): string => repo.git('rev-parse', spec).trim()
    const [bin, text, empty, tree] = [
      'HEAD:bin.dat',
      'HEAD:text.txt',
      'HEAD:empty.txt',
      'HEAD^{tree}'
    ].map(id)
    repo.git('tag', '-a', '-m', 'points at a blob', 'blob-tag', text)
    const tag = id('blob-tag')
    const absent = 'f'.repeat(40)

    const reader = openObjectReader(repo.path)
    try {
      const results = await Promise.all([
        reader.info(bin),
        reader.blob(bin, 1024),
        reader.info(absent),
        reader.blob(absent, 1024),
        reader.blob(text, 1024),
        reader.blob(text, 5),
        reader.blob(empty, 1024),
        reader.info(tree),
        reader.blob(tree, 1024),
        reader.info(tag),
        reader.blob(tag, 1024)
      ])
      expect(results).toEqual([
        { type: 'blob', size: binary.length },
        binary,
        null,
        null,
        Buffer.from('line one\nline two\n'),
        null,
        Buffer.alloc(0),
        { type: 'tree', size: Number(repo.git('cat-file', '-s', tree).trim()) },
        null,
        { type: 'tag', size: Number(repo.git('cat-file', '-s', tag).trim()) },
        // `cat-file blob` peels a tag; so does the batch read.
        Buffer.from('line one\nline two\n')
      ])
    } finally {
      reader.close()
    }
  })

  it('starts nothing for reads that arrive after close', async () => {
    const reader = openObjectReader(repo.path)
    reader.close()
    await expect(reader.info(oid)).rejects.toThrow('closed')
    await expect(reader.blob(oid, 10)).resolves.toBeNull()
  })

  it('fails info reads, and reports no blob, when git cannot start there', async () => {
    const reader = openObjectReader(join(repo.path, 'no-such-directory'))
    try {
      await expect(reader.info(oid)).rejects.toThrow()
      await expect(reader.blob(oid, 10)).resolves.toBeNull()
    } finally {
      reader.close()
    }
  })
})
