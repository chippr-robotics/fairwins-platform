import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../components/Header', () => ({ default: () => <div data-testid="header" /> }))
vi.mock('../components/Footer', () => ({ default: () => <div data-testid="footer" /> }))

import LandingPage from '../components/LandingPage'
import RequestAccessForm from '../components/landing/RequestAccessForm'
import { buildRequestMailto, validateRequest } from '../components/landing/requestAccess'
import { tenantBrand } from '../config/tenant'

const renderPage = () => render(<MemoryRouter><LandingPage /></MemoryRouter>)

describe('LandingPage (spec 117: invite-only, institutional)', () => {
  it('offers Request access and Member sign in, and no sign-up or Launch App', () => {
    renderPage()
    const hero = document.getElementById('hero')
    expect(within(hero).getByRole('button', { name: 'Request access' })).toBeInTheDocument()
    expect(within(hero).getByRole('button', { name: 'Member sign in' })).toBeInTheDocument()
    const text = document.body.textContent
    expect(text).not.toMatch(/sign up|sign-up|create (an )?account|launch app|get started/i)
  })

  it('leads with custody, not wagers', () => {
    renderPage()
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1.textContent).not.toMatch(/wager|bet|predict|pool/i)
    expect(h1.textContent).toMatch(/self-custody/i)
    // Wagers exist only as an optional module.
    const modules = document.getElementById('modules')
    expect(within(modules).getByText('Peer-to-peer wagers')).toBeInTheDocument()
  })

  it('names the API after the tenant, never a hardcoded brand', () => {
    renderPage()
    const { displayName } = tenantBrand()
    expect(screen.getByRole('heading', { name: `The ${displayName} API` })).toBeInTheDocument()
  })

  it('states plainly that the platform contracts are not externally audited', () => {
    renderPage()
    expect(document.getElementById('diligence').textContent).toMatch(/have not been audited by an external firm/)
  })
})

describe('RequestAccessForm (FR-004: organisation, email, note, nothing else)', () => {
  it('collects exactly three fields', () => {
    const { container } = render(<RequestAccessForm to="ops@example.com" displayName="Acme" openMail={() => {}} />)
    const inputs = container.querySelectorAll('input, textarea, select')
    expect([...inputs].map((i) => i.name)).toEqual(['org', 'email', 'note'])
  })

  it('refuses to open a draft until organisation and a valid email are given', () => {
    const openMail = vi.fn()
    render(<RequestAccessForm to="ops@example.com" displayName="Acme" openMail={openMail} />)
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }))
    expect(openMail).not.toHaveBeenCalled()
    expect(screen.getByText('Enter your organisation.')).toBeInTheDocument()
    expect(screen.getByText('Enter a contact email.')).toBeInTheDocument()
  })

  it('opens a mail draft to the tenant address and confirms without claiming receipt', () => {
    const openMail = vi.fn()
    render(<RequestAccessForm to="ops@example.com" displayName="Acme" openMail={openMail} />)
    fireEvent.change(screen.getByLabelText('Organisation'), { target: { value: 'Example Bank' } })
    fireEvent.change(screen.getByLabelText('Work email'), { target: { value: 'dat@example.bank' } })
    fireEvent.change(screen.getByLabelText(/What are you evaluating/), { target: { value: 'Treasury custody' } })
    fireEvent.click(screen.getByRole('button', { name: 'Request access' }))

    expect(openMail).toHaveBeenCalledTimes(1)
    const url = openMail.mock.calls[0][0]
    expect(url.startsWith('mailto:ops%40example.com?')).toBe(true)
    const params = new URLSearchParams(url.split('?')[1])
    expect(params.get('subject')).toBe('Access request: Example Bank')
    expect(params.get('body')).toContain('Contact email: dat@example.bank')
    expect(params.get('body')).toContain('Treasury custody')

    const status = screen.getByRole('status')
    expect(status.textContent).toMatch(/Send it from there to finish/)
    expect(status.textContent).not.toMatch(/received|submitted/i)
  })

  it('says requests are not open when the tenant has no support address', () => {
    render(<RequestAccessForm to="" displayName="Acme" openMail={() => {}} />)
    expect(screen.getByText(/not open on this deployment/)).toBeInTheDocument()
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('helpers: validation limits and an encoded mailto', () => {
    expect(validateRequest({ org: 'x'.repeat(121), email: 'a@b.co', note: '' }).org).toBeTruthy()
    expect(validateRequest({ org: 'X', email: 'not-an-email', note: '' }).email).toBeTruthy()
    expect(validateRequest({ org: 'X', email: 'a@b.co', note: 'n'.repeat(1001) }).note).toBeTruthy()
    expect(validateRequest({ org: 'X', email: 'a@b.co', note: '' })).toEqual({})
    expect(buildRequestMailto('a@b.co', 'Acme', { org: 'A&B', email: 'c@d.co', note: '' })).toContain('A%26B')
  })
})
