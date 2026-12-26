import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { axe } from 'vitest-axe'
import PortalNav from '../components/ui/PortalNav'

const ITEMS = [
  { id: 'account', label: 'Account' },
  { id: 'reports', label: 'Reporting' },
  { id: 'swap', label: 'Swap' },
]

describe('PortalNav (vertical sidebar tabs)', () => {
  it('renders a vertical tablist with every item', () => {
    render(<PortalNav items={ITEMS} activeId="account" onSelect={vi.fn()} ariaLabel="Account sections" />)
    const list = screen.getByRole('tablist', { name: /account sections/i })
    expect(list).toHaveAttribute('aria-orientation', 'vertical')
    for (const item of ITEMS) {
      expect(screen.getByRole('tab', { name: item.label })).toBeInTheDocument()
    }
  })

  it('marks the active item with aria-selected', () => {
    render(<PortalNav items={ITEMS} activeId="reports" onSelect={vi.fn()} ariaLabel="Account sections" />)
    expect(screen.getByRole('tab', { name: 'Reporting' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Account' })).toHaveAttribute('aria-selected', 'false')
  })

  it('calls onSelect with the item id when a tab is clicked', () => {
    const onSelect = vi.fn()
    render(<PortalNav items={ITEMS} activeId="account" onSelect={onSelect} ariaLabel="Account sections" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Reporting' }))
    expect(onSelect).toHaveBeenCalledWith('reports')
  })

  it('has no axe violations', async () => {
    const { container } = render(
      <PortalNav items={ITEMS} activeId="account" onSelect={vi.fn()} ariaLabel="Account sections" />
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})

const GROUPS = [
  { label: 'Admin', items: [{ id: 'account', label: 'Account' }] },
  {
    label: 'Finance',
    items: [
      { id: 'trade', label: 'Trade' },
      { id: 'predict', label: 'Predict' },
    ],
  },
]

describe('PortalNav (grouped rail)', () => {
  it('renders a group heading for each group with its tabs beneath', () => {
    render(<PortalNav groups={GROUPS} activeId="account" onSelect={vi.fn()} ariaLabel="Account sections" />)
    expect(screen.getByText('Admin')).toBeInTheDocument()
    expect(screen.getByText('Finance')).toBeInTheDocument()
    for (const group of GROUPS) {
      for (const item of group.items) {
        expect(screen.getByRole('tab', { name: item.label })).toBeInTheDocument()
      }
    }
  })

  it('keeps every grouped entry inside the single tablist', () => {
    render(<PortalNav groups={GROUPS} activeId="account" onSelect={vi.fn()} ariaLabel="Account sections" />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(3)
  })

  it('calls onSelect with the item id when a grouped tab is clicked', () => {
    const onSelect = vi.fn()
    render(<PortalNav groups={GROUPS} activeId="account" onSelect={onSelect} ariaLabel="Account sections" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Predict' }))
    expect(onSelect).toHaveBeenCalledWith('predict')
  })

  it('has no axe violations when grouped', async () => {
    const { container } = render(
      <PortalNav groups={GROUPS} activeId="account" onSelect={vi.fn()} ariaLabel="Account sections" />
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})

// --- Collapsed (icon-only) rail -----------------------------------------------------------------
// Collapsing must not amputate the nav: every section stays clickable and keeps its accessible
// name, so the rail is one control in two widths rather than two different navigations.

describe('PortalNav (collapsed icon rail)', () => {
  const ICON_GROUPS = [
    { label: 'Control Room', items: [{ id: 'overview', label: 'Overview', icon: 'grid' }] },
    {
      label: 'Compliance',
      items: [
        { id: 'deny-list', label: 'Deny-list', icon: 'ban' },
        { id: 'members', label: 'Members', icon: 'users' },
      ],
    },
  ]

  it('still renders every item, with its label as the accessible name', () => {
    render(<PortalNav groups={ICON_GROUPS} activeId="overview" onSelect={vi.fn()} collapsed ariaLabel="Sections" />)
    expect(screen.getAllByRole('tab')).toHaveLength(3)
    for (const group of ICON_GROUPS) {
      for (const item of group.items) {
        expect(screen.getByRole('tab', { name: item.label })).toBeInTheDocument()
      }
    }
  })

  it('marks the rail collapsed and gives each item a tooltip', () => {
    const { container } = render(
      <PortalNav groups={ICON_GROUPS} activeId="overview" onSelect={vi.fn()} collapsed ariaLabel="Sections" />
    )
    expect(container.querySelector('.portal-nav')).toHaveClass('portal-nav--collapsed')
    expect(screen.getByRole('tab', { name: 'Members' })).toHaveAttribute('title', 'Members')
  })

  it('renders an icon for every item so the collapsed rail is never blank', () => {
    const { container } = render(
      <PortalNav items={ITEMS} activeId="account" onSelect={vi.fn()} collapsed ariaLabel="Sections" />
    )
    // ITEMS carry no icon; each falls back to its initial rather than an empty square.
    expect(container.querySelectorAll('.portal-nav-item-icon')).toHaveLength(ITEMS.length)
    expect(screen.getByText('A')).toBeInTheDocument()
  })

  it('leaves the expanded rail unchanged (no icon tile for icon-less items)', () => {
    const { container } = render(
      <PortalNav items={ITEMS} activeId="account" onSelect={vi.fn()} ariaLabel="Sections" />
    )
    expect(container.querySelector('.portal-nav')).not.toHaveClass('portal-nav--collapsed')
    expect(container.querySelectorAll('.portal-nav-item-icon')).toHaveLength(0)
    expect(screen.getByRole('tab', { name: 'Account' })).not.toHaveAttribute('title')
  })

  it('an icon-less item opted into showIcon gets the initial-letter fallback even expanded', () => {
    const { container } = render(
      <PortalNav
        items={[{ id: 'favorite-1', label: 'Token Mint', showIcon: true }]}
        activeId="favorite-1"
        onSelect={vi.fn()}
        ariaLabel="Sections"
      />
    )
    expect(container.querySelector('.portal-nav')).not.toHaveClass('portal-nav--collapsed')
    expect(container.querySelectorAll('.portal-nav-item-icon')).toHaveLength(1)
    expect(screen.getByText('T')).toBeInTheDocument()
  })

  it('still selects when a collapsed item is clicked', () => {
    const onSelect = vi.fn()
    render(<PortalNav groups={ICON_GROUPS} activeId="overview" onSelect={onSelect} collapsed ariaLabel="Sections" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Deny-list' }))
    expect(onSelect).toHaveBeenCalledWith('deny-list')
  })

  it('has no axe violations when collapsed', async () => {
    const { container } = render(
      <PortalNav groups={ICON_GROUPS} activeId="overview" onSelect={vi.fn()} collapsed ariaLabel="Sections" />
    )
    expect(await axe(container)).toHaveNoViolations()
  })
})

/* ---------------------------------------------------------------------------------------------
 * Spec 081 — opt-in accordion groups.
 *
 * PortalNav is shared by the Admin Panel, the My Account portal, and the global nav drawer. The
 * blocks below prove the accordion behaviour is OPT-IN: without `collapsibleGroups` the component
 * must take exactly the render path the two portal rails have always taken. A regression here
 * would fold the Admin Panel's rail as a side effect of a nav-drawer feature.
 * ------------------------------------------------------------------------------------------- */

const ACCORDION_GROUPS = [
  { label: 'Finance', items: [{ id: 'earn', label: 'Earn', icon: 'sprout' }, { id: 'trade', label: 'Trade' }] },
  { label: 'Tools', items: [{ id: 'custody', label: 'Protect' }] },
]

describe('PortalNav — without collapsibleGroups (Admin / My Account rails)', () => {
  it('renders group headings as presentational, not as controls', () => {
    const { container } = render(
      <PortalNav variant="tabs" groups={ACCORDION_GROUPS} activeId="earn" onSelect={() => {}} ariaLabel="Sections" />
    )

    const headings = Array.from(container.querySelectorAll('.portal-nav-group-label'))
    expect(headings.map((el) => el.textContent)).toEqual(['Finance', 'Tools'])
    for (const heading of headings) {
      expect(heading.tagName).toBe('SPAN')
      expect(heading).toHaveAttribute('role', 'presentation')
      expect(heading).not.toHaveAttribute('aria-expanded')
    }
    expect(container.querySelector('.portal-nav-group-toggle')).toBeNull()
    expect(container.querySelector('.portal-nav-group-items')).toBeNull()
  })

  it('renders every item in every group, none collapsed', () => {
    render(<PortalNav variant="tabs" groups={ACCORDION_GROUPS} activeId="earn" onSelect={() => {}} ariaLabel="Sections" />)
    expect(screen.getAllByRole('tab').map((el) => el.textContent)).toEqual(['Earn', 'Trade', 'Protect'])
    expect(screen.getByRole('tab', { name: 'Earn' })).toHaveAttribute('aria-selected', 'true')
  })

  it('keeps the flat items form working', () => {
    const onSelect = vi.fn()
    render(
      <PortalNav variant="tabs" items={ACCORDION_GROUPS[0].items} activeId="trade" onSelect={onSelect} ariaLabel="Sections" />
    )
    fireEvent.click(screen.getByRole('tab', { name: 'Earn' }))
    expect(onSelect).toHaveBeenCalledWith('earn')
  })
})

describe('PortalNav — with collapsibleGroups (the nav drawer)', () => {
  const collapsible = (expanded, onToggle = () => {}) => ({
    expanded,
    keyFor: (group) => group.label.toLowerCase(),
    onToggle,
  })

  it('turns headings into toggles that expose their state and the region they control', () => {
    render(
      <PortalNav
        variant="nav"
        groups={ACCORDION_GROUPS}
        activeId="earn"
        onSelect={() => {}}
        ariaLabel="Sections"
        collapsibleGroups={collapsible({ finance: true, tools: false })}
      />
    )

    const finance = screen.getByRole('button', { name: /^Finance section$/ })
    expect(finance).toHaveAttribute('aria-expanded', 'true')
    const panel = document.getElementById(finance.getAttribute('aria-controls'))
    expect(within(panel).getByRole('button', { name: 'Earn' })).toBeInTheDocument()

    expect(screen.getByRole('button', { name: /^Tools section$/ })).toHaveAttribute('aria-expanded', 'false')
    // Unmounted, not hidden.
    expect(screen.queryByRole('button', { name: 'Protect' })).not.toBeInTheDocument()
  })

  it('reports the toggled group by its key', () => {
    const onToggle = vi.fn()
    render(
      <PortalNav
        variant="nav"
        groups={ACCORDION_GROUPS}
        activeId="earn"
        onSelect={() => {}}
        ariaLabel="Sections"
        collapsibleGroups={collapsible({ finance: true, tools: false }, onToggle)}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /^Tools section$/ }))
    expect(onToggle).toHaveBeenCalledWith('tools')
  })

  it('gives the panel a valid DOM id even when the key is not one', () => {
    // `aria-controls` is a space-separated IDREF list, so a raw label like "Quick Access" would
    // parse as two references to elements that do not exist — the heading would silently control
    // nothing. The id is sanitized independently of the logical key.
    render(
      <PortalNav
        variant="nav"
        groups={[{ label: 'Quick Access', items: [{ id: 'home', label: 'Home' }] }]}
        activeId="home"
        onSelect={() => {}}
        ariaLabel="Sections"
        collapsibleGroups={{ expanded: { 'Quick Access': true }, onToggle: () => {} }}
      />
    )
    const heading = screen.getByRole('button', { name: /^Quick Access section$/ })
    const panelId = heading.getAttribute('aria-controls')
    expect(panelId).not.toMatch(/\s/)
    expect(document.getElementById(panelId)).toContainElement(
      screen.getByRole('button', { name: 'Home' })
    )
  })

  it('falls back to the group label when no keyFor is supplied', () => {
    const onToggle = vi.fn()
    render(
      <PortalNav
        variant="nav"
        groups={ACCORDION_GROUPS}
        activeId="earn"
        onSelect={() => {}}
        ariaLabel="Sections"
        collapsibleGroups={{ expanded: { Finance: true }, onToggle }}
      />
    )
    expect(screen.getByRole('button', { name: /^Finance section$/ })).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(screen.getByRole('button', { name: /^Tools section$/ }))
    expect(onToggle).toHaveBeenCalledWith('Tools')
  })

  it('ignores collapsibleGroups entirely in the collapsed icon rail', () => {
    // A 64px gutter has no room for a heading control, and folding it would strand sections
    // behind a control that does not exist there.
    const { container } = render(
      <PortalNav
        variant="nav"
        groups={ACCORDION_GROUPS}
        activeId="earn"
        onSelect={() => {}}
        ariaLabel="Sections"
        collapsed
        collapsibleGroups={collapsible({ finance: false, tools: false })}
      />
    )
    expect(container.querySelector('.portal-nav-group-toggle')).toBeNull()
    expect(screen.getByRole('button', { name: 'Protect' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Earn' })).toBeInTheDocument()
  })
})

describe('PortalNav — emptyMessage', () => {
  it('says nothing matched rather than rendering a blank rail', () => {
    render(
      <PortalNav
        variant="nav"
        groups={[]}
        activeId={null}
        onSelect={() => {}}
        ariaLabel="Sections"
        emptyMessage="No menu entries match “zzz”"
      />
    )
    expect(screen.getByRole('status')).toHaveTextContent('No menu entries match')
  })

  it('renders nothing extra when the rail is empty but no message was supplied', () => {
    const { container } = render(
      <PortalNav variant="nav" groups={[]} activeId={null} onSelect={() => {}} ariaLabel="Sections" />
    )
    expect(container.querySelector('.portal-nav').childElementCount).toBe(0)
  })
})
