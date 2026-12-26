import { describe, it, expect } from 'vitest'
import { HOME_ITEM, LEGACY_TRANSFER_TAB, NAV_GROUPS, WAGERS_PATH, groupForTab, pathForNavItem } from '../config/appNav'

// Wagers is a mode of Payments (spec 127), and Payments owns the menu entry.
describe('appNav — Payments holds send and wager', () => {
  it('routes the wagers id to its mode, so saved links built from the id still land on it', () => {
    expect(pathForNavItem('wagers')).toBe(WAGERS_PATH)
    expect(pathForNavItem(HOME_ITEM.id)).toBe('/app')
    expect(pathForNavItem('earn')).toBe('/wallet?tab=earn')
  })

  it('lists neither Wagers nor the retired Transfer section', () => {
    const ids = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id))
    for (const id of ['wagers', LEGACY_TRANSFER_TAB]) {
      expect(ids).not.toContain(id)
      expect(groupForTab(id)).toBeNull()
    }
  })
})
