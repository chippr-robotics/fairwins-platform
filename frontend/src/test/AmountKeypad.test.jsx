import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import AmountKeypad from '../components/ui/AmountKeypad'

const paste = (text, props = {}) => {
  const onChange = vi.fn()
  render(<AmountKeypad value="" onChange={onChange} maxFractionDigits={6} ariaLabel="Amount" id="amt" {...props} />)
  fireEvent.paste(screen.getByRole('group', { name: 'Amount' }), { clipboardData: { getData: () => text } })
  return onChange
}

describe('AmountKeypad paste', () => {
  it.each([
    ['12.5', '12.5'],
    [' 1,234.5 ', '1234.5'],
    ['0.123456789', '0.123456'],
  ])('%s becomes %s', (text, expected) => {
    expect(paste(text)).toHaveBeenCalledWith(expected)
  })

  it.each(['0x2222222222222222222222222222222222222222', '-5', '1e5', '1.2.3', '.', ''])('ignores %s', (text) => {
    expect(paste(text)).not.toHaveBeenCalled()
  })

  it('ignores a paste while disabled', () => {
    expect(paste('5', { disabled: true })).not.toHaveBeenCalled()
  })
})
