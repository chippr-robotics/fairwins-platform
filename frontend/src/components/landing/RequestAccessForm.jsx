import { useId, useState } from 'react'

/*
 * "Request access" (spec 117 FR-004): organisation, contact email, a note,
 * and nothing else.
 *
 * There is no intake service yet, so the form does not post anywhere. It opens
 * the visitor's own mail client with the request addressed to the tenant's
 * support address, and says so before and after. That keeps the FR-004 promise
 * literally: the page stores nothing about the visitor, and the confirmation
 * never claims a request was received when only a draft was opened. When the
 * edge intake from spec 117 exists, this is the one component to repoint.
 */

import { LIMITS, buildRequestMailto, validateRequest } from './requestAccess'

export default function RequestAccessForm({ to, displayName, openMail = (url) => { window.location.href = url } }) {
  const id = useId()
  const [fields, setFields] = useState({ org: '', email: '', note: '' })
  const [errors, setErrors] = useState({})
  const [sent, setSent] = useState(false)

  if (!to) {
    return (
      <div className="lp-form lp-form-empty" role="note">
        <p>Access requests are not open on this deployment yet.</p>
      </div>
    )
  }

  const set = (key) => (e) => setFields((f) => ({ ...f, [key]: e.target.value }))

  const submit = (e) => {
    e.preventDefault()
    const next = validateRequest(fields)
    setErrors(next)
    if (Object.keys(next).length) return
    openMail(buildRequestMailto(to, displayName, {
      org: fields.org.trim(),
      email: fields.email.trim(),
      note: fields.note.trim(),
    }))
    setSent(true)
  }

  if (sent) {
    return (
      <div className="lp-form lp-form-done" role="status">
        <h3>Your email is ready to send</h3>
        <p>
          Your mail app opened a message to <a href={`mailto:${to}`}>{to}</a> with your request.
          Send it from there to finish. We reply by email.
        </p>
        <p className="lp-form-fine">
          If nothing opened, write to <a href={`mailto:${to}`}>{to}</a> directly.
        </p>
        <button type="button" className="lp-btn-link" onClick={() => setSent(false)}>
          Edit the request
        </button>
      </div>
    )
  }

  const field = (key) => ({
    id: `${id}-${key}`,
    name: key,
    value: fields[key],
    onChange: set(key),
    'aria-invalid': errors[key] ? 'true' : undefined,
    'aria-describedby': errors[key] ? `${id}-${key}-err` : undefined,
  })

  return (
    <form className="lp-form" onSubmit={submit} noValidate aria-label="Request access">
      <div className="lp-field">
        <label htmlFor={`${id}-org`}>Organisation</label>
        <input type="text" autoComplete="organization" maxLength={LIMITS.org} required {...field('org')} />
        {errors.org && <p className="lp-field-err" id={`${id}-org-err`}>{errors.org}</p>}
      </div>
      <div className="lp-field">
        <label htmlFor={`${id}-email`}>Work email</label>
        <input type="email" autoComplete="email" maxLength={LIMITS.email} required {...field('email')} />
        {errors.email && <p className="lp-field-err" id={`${id}-email-err`}>{errors.email}</p>}
      </div>
      <div className="lp-field">
        <label htmlFor={`${id}-note`}>
          What are you evaluating? <span className="lp-optional">(optional)</span>
        </label>
        <textarea rows={4} maxLength={LIMITS.note} {...field('note')} />
        {errors.note && <p className="lp-field-err" id={`${id}-note-err`}>{errors.note}</p>}
      </div>
      <button type="submit" className="lp-btn-primary">Request access</button>
      <p className="lp-form-fine">
        This opens an email from your own mail app to {to}. Nothing you type here is stored by
        this page.
      </p>
    </form>
  )
}
