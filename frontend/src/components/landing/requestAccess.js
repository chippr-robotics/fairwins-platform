/* Request-access helpers (spec 117 FR-004). Kept apart from the component for fast refresh. */

export const LIMITS = { org: 120, email: 254, note: 1000 }

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function buildRequestMailto(to, displayName, { org, email, note }) {
  const subject = `Access request: ${org}`
  const body = [
    `Organisation: ${org}`,
    `Contact email: ${email}`,
    '',
    note ? note : '(no note)',
    '',
    `Sent from the ${displayName} request access form.`,
  ].join('\n')
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

export function validateRequest({ org, email, note }) {
  const errors = {}
  if (!org.trim()) errors.org = 'Enter your organisation.'
  else if (org.length > LIMITS.org) errors.org = `Keep it under ${LIMITS.org} characters.`
  if (!email.trim()) errors.email = 'Enter a contact email.'
  else if (!EMAIL_SHAPE.test(email.trim()) || email.length > LIMITS.email) errors.email = 'Enter a valid email address.'
  if (note.length > LIMITS.note) errors.note = `Keep the note under ${LIMITS.note} characters.`
  return errors
}
