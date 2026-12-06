import { describe, expect, it } from 'vitest'
import {
  changeRehearsalActivity,
  rehearsalActivityView,
  rehearsalBusyIn,
  type RehearsalActivityMap
} from './rehearsalActivity'

describe('rehearsal activity per repository (#255)', () => {
  it('changes one entry and removes it once nothing is left', () => {
    let activity: RehearsalActivityMap = {}
    activity = changeRehearsalActivity(activity, '/a', { busy: true, execution: '/a' })
    activity = changeRehearsalActivity(activity, '/b', { routing: true })
    expect(activity).toEqual({ '/a': { busy: true, execution: '/a' }, '/b': { routing: true } })
    activity = changeRehearsalActivity(activity, '/a', { busy: false, execution: null })
    expect(activity).toEqual({ '/b': { routing: true } })
  })

  it('leaves the map it was given untouched', () => {
    const before: RehearsalActivityMap = { '/a': { busy: true } }
    changeRehearsalActivity(before, '/a', { busy: false })
    expect(before).toEqual({ '/a': { busy: true } })
  })

  it("views busy and routing as the open repository's own", () => {
    const activity: RehearsalActivityMap = { '/a': { busy: true, routing: true } }
    expect(rehearsalActivityView(activity, '/a')).toMatchObject({
      rehearsalBusy: true,
      rehearsalRouting: true
    })
    expect(rehearsalActivityView(activity, '/b')).toMatchObject({
      rehearsalBusy: false,
      rehearsalRouting: false
    })
    expect(rehearsalActivityView(activity, null)).toMatchObject({ rehearsalBusy: false })
  })

  it("views the execution as the open repository's own first, else another's", () => {
    const activity: RehearsalActivityMap = {
      '/a': { busy: true, execution: '/a' },
      '/b': { busy: true, execution: '/b' }
    }
    expect(rehearsalActivityView(activity, '/b').rehearsalExecutionRepo).toBe('/b')
    expect(rehearsalActivityView(activity, '/c').rehearsalExecutionRepo).toBe('/a')
    expect(rehearsalActivityView({}, '/c').rehearsalExecutionRepo).toBeNull()
  })

  it('asks the open repository through the field its panels read, others through the map', () => {
    const state = {
      repoPath: '/a',
      rehearsalBusy: false,
      rehearsalActivity: { '/b': { busy: true as const } }
    }
    expect(rehearsalBusyIn(state, '/a')).toBe(false)
    expect(rehearsalBusyIn(state, '/b')).toBe(true)
    expect(rehearsalBusyIn({ ...state, rehearsalBusy: true }, '/a')).toBe(true)
  })
})
