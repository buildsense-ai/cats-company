import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from '../components/Icons'

export function RecruitSelect<Value extends string>({ id, label, value, options, pending = false, align = 'end', onChange }: {
  id: string
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  pending?: boolean
  align?: 'start' | 'end'
  onChange: (value: Value) => void
}) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const listbox = useRef<HTMLDivElement>(null)
  const currentLabel = options.find((option) => option.value === value)?.label ?? options[0]?.label

  useLayoutEffect(() => {
    if (!open || !trigger.current || !listbox.current) return
    const button = trigger.current
    const menu = listbox.current

    function positionMenu() {
      const rect = button.getBoundingClientRect()
      const spaceBelow = window.innerHeight - rect.bottom
      menu.dataset.placement = spaceBelow < menu.offsetHeight + 12 && rect.top > spaceBelow ? 'above' : 'below'
    }

    positionMenu()
    menu.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
    window.addEventListener('resize', positionMenu)
    return () => window.removeEventListener('resize', positionMenu)
  }, [open])

  useEffect(() => {
    if (!open) return
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])

  function closeAndFocus() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  function handleListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault()
      closeAndFocus()
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const options = Array.from(event.currentTarget.querySelectorAll('button'))
    const current = options.findIndex((option) => option === document.activeElement)
    let next = current + (event.key === 'ArrowUp' ? -1 : 1)
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = options.length - 1
    options[(next + options.length) % options.length]?.focus({ preventScroll: true })
  }

  return (
    <div className="recruit-select" data-align={align} ref={container}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
      <button id={id} className="recruit-secondary recruit-select-trigger" type="button" ref={trigger}
        aria-label={`${label} ${pending ? '保存中…' : currentLabel}`} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? `${id}-options` : undefined} aria-disabled={pending}
        onClick={() => { if (!pending) setOpen(!open) }}
        onKeyDown={(event) => {
          if (!pending && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
            event.preventDefault()
            setOpen(true)
          }
        }}>
        <span id={`${id}-value`}>{pending ? '保存中…' : currentLabel}</span>
        <Icon name="chevronDown" />
      </button>
      {open && <div className="recruit-select-menu" id={`${id}-options`} ref={listbox}
        role="listbox" aria-label={label} onKeyDown={handleListKey}>
        {options.map((option) => (
          <button className="recruit-select-option" type="button" role="option" aria-selected={option.value === value} tabIndex={-1}
            key={option.value} onClick={() => {
              closeAndFocus()
              if (option.value !== value) onChange(option.value)
            }}>
            {option.label}
            {option.value === value && <Icon name="check" />}
          </button>
        ))}
      </div>}
    </div>
  )
}
