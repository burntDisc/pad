import { useState, useEffect, useRef, useCallback } from 'react'
import './App.css'

const WS_URL = import.meta.env.DEV
  ? 'ws://localhost:3001'
  : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`

function useSharedPad() {
  const wsRef = useRef(null)
  const callbackRef = useRef(null)

  useEffect(() => {
    let timeout
    function connect() {
      const ws = new WebSocket(WS_URL)
      wsRef.current = ws
      ws.onclose = () => { timeout = setTimeout(connect, 2000) }
      ws.onmessage = (e) => {
        try { callbackRef.current?.(JSON.parse(e.data)) } catch {}
      }
    }
    connect()
    return () => { clearTimeout(timeout); wsRef.current?.close() }
  }, [])

  const send = useCallback((msg) => {
    if (wsRef.current?.readyState === WebSocket.OPEN)
      wsRef.current.send(JSON.stringify(msg))
  }, [])

  return { send, callbackRef }
}

function App() {
  const cellsRef = useRef(new Map())
  const cursorRef = useRef({ row: 0, col: 0 })
  const scrollRef = useRef({ row: 0, col: 0 })
  const charSizeRef = useRef({ w: 9.6, h: 22 })
  const viewportRef = useRef({ rows: 40, cols: 120 })

  const containerRef = useRef(null)
  const probeRef = useRef(null)
  const hiddenRef = useRef(null)
  const [, setTick] = useState(0)
  const rerender = useCallback(() => setTick(t => t + 1), [])

  const { send, callbackRef } = useSharedPad()

  const focusInput = useCallback(() => {
    hiddenRef.current?.focus({ preventScroll: true })
  }, [])

  // Stable helpers — only use refs so they're safe in any closure
  const applyCell = useCallback((row, col, char) => {
    const cells = cellsRef.current
    if (char === ' ') {
      cells.get(row)?.delete(col)
      if (cells.get(row)?.size === 0) cells.delete(row)
    } else {
      if (!cells.has(row)) cells.set(row, new Map())
      cells.get(row).set(col, char)
    }
  }, [])

  const moveCursor = useCallback((row, col) => {
    if (row < 0) row = 0
    if (col < 0) col = 0
    cursorRef.current = { row, col }
    const s = scrollRef.current
    const vp = viewportRef.current
    let sr = s.row, sc = s.col
    if (row < sr) sr = row
    if (row >= sr + vp.rows - 2) sr = row - vp.rows + 3
    if (col < sc) sc = col
    if (col >= sc + vp.cols - 2) sc = col - vp.cols + 3
    scrollRef.current = { row: Math.max(0, sr), col: Math.max(0, sc) }
    rerender()
  }, [rerender])

  // Measure char size and viewport
  useEffect(() => {
    function measure() {
      if (probeRef.current) {
        const r = probeRef.current.getBoundingClientRect()
        charSizeRef.current = { w: r.width / 10, h: r.height }
      }
      if (containerRef.current) {
        const { width, height } = containerRef.current.getBoundingClientRect()
        const { w, h } = charSizeRef.current
        viewportRef.current = {
          rows: Math.ceil(height / h) + 2,
          cols: Math.ceil(width / w) + 2,
        }
      }
      rerender()
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [rerender])

  useEffect(() => { focusInput() }, [focusInput])

  // Keyboard input via native listeners — React's synthetic onBeforeInput uses
  // event delegation which calls preventDefault too late to cancel browser input.
  useEffect(() => {
    const el = hiddenRef.current
    if (!el) return

    // beforeinput: handles character insertion, backspace, delete, enter.
    // More reliable than keydown for mobile virtual keyboards.
    const onBeforeInput = (e) => {
      e.preventDefault()
      const { row, col } = cursorRef.current
      if (e.inputType === 'insertText' && e.data) {
        let c = col
        for (const char of e.data) {
          if (char !== '\t' && char !== '\n') {
            applyCell(row, c, char)
            send({ type: 'cell', row, col: c, char })
            c++
          }
        }
        moveCursor(row, c)
      } else if (e.inputType === 'deleteContentBackward') {
        if (col > 0) {
          applyCell(row, col - 1, ' ')
          send({ type: 'cell', row, col: col - 1, char: ' ' })
          moveCursor(row, col - 1)
        } else if (row > 0) {
          moveCursor(row - 1, 0)
        }
      } else if (e.inputType === 'deleteContentForward') {
        applyCell(row, col, ' ')
        send({ type: 'cell', row, col, char: ' ' })
        rerender()
      } else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
        moveCursor(row + 1, 0)
      }
    }

    // keydown: handles navigation keys that don't fire beforeinput.
    const onKeyDown = (e) => {
      const { row, col } = cursorRef.current
      if (e.key === 'Tab') {
        e.preventDefault(); moveCursor(row, col + 4)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault(); moveCursor(row, Math.max(0, col - 1))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault(); moveCursor(row, col + 1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault(); moveCursor(Math.max(0, row - 1), col)
      } else if (e.key === 'ArrowDown') {
        e.preventDefault(); moveCursor(row + 1, col)
      } else if (e.key === 'Home') {
        e.preventDefault(); moveCursor(row, 0)
      } else if (e.key === 'End') {
        e.preventDefault()
        const rowMap = cellsRef.current.get(row)
        moveCursor(row, rowMap?.size ? Math.max(...rowMap.keys()) + 1 : 0)
      }
    }

    el.addEventListener('beforeinput', onBeforeInput)
    el.addEventListener('keydown', onKeyDown)
    return () => {
      el.removeEventListener('beforeinput', onBeforeInput)
      el.removeEventListener('keydown', onKeyDown)
    }
  }, [send, applyCell, moveCursor, rerender])

  // Wheel scrolling
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const onWheel = (e) => {
      e.preventDefault()
      const { w: cw, h: ch } = charSizeRef.current
      const s = scrollRef.current
      const dRow = e.deltaMode === 0 ? Math.round(e.deltaY / ch) : Math.round(e.deltaY)
      const dCol = e.deltaMode === 0 ? Math.round(e.deltaX / cw) : Math.round(e.deltaX)
      scrollRef.current = {
        row: Math.max(0, s.row + dRow),
        col: Math.max(0, s.col + dCol),
      }
      rerender()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [rerender])

  // Touch: swipe to scroll, tap to place cursor
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let start = null

    const onTouchStart = (e) => {
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY, scrollRow: scrollRef.current.row, scrollCol: scrollRef.current.col }
    }
    const onTouchMove = (e) => {
      if (!start) return
      e.preventDefault()
      const t = e.touches[0]
      const { w: cw, h: ch } = charSizeRef.current
      scrollRef.current = {
        row: Math.max(0, start.scrollRow + Math.round((start.y - t.clientY) / ch)),
        col: Math.max(0, start.scrollCol + Math.round((start.x - t.clientX) / cw)),
      }
      rerender()
    }
    const onTouchEnd = (e) => {
      if (!start) return
      const t = e.changedTouches[0]
      if (Math.abs(t.clientX - start.x) < 10 && Math.abs(t.clientY - start.y) < 10) {
        const rect = el.getBoundingClientRect()
        const { w: cw, h: ch } = charSizeRef.current
        const s = scrollRef.current
        moveCursor(
          Math.max(0, Math.floor((t.clientY - rect.top) / ch) + s.row),
          Math.max(0, Math.floor((t.clientX - rect.left) / cw) + s.col),
        )
      }
      focusInput()
      start = null
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
    }
  }, [rerender, moveCursor, focusInput])

  callbackRef.current = (msg) => {
    if (msg.type === 'init') {
      const m = new Map()
      for (const [row, col, char] of msg.cells) {
        if (!m.has(row)) m.set(row, new Map())
        m.get(row).set(col, char)
      }
      cellsRef.current = m
      rerender()
    } else if (msg.type === 'cell') {
      applyCell(msg.row, msg.col, msg.char)
      rerender()
    }
  }

  const handleClick = useCallback((e) => {
    const rect = containerRef.current.getBoundingClientRect()
    const { w: cw, h: ch } = charSizeRef.current
    const s = scrollRef.current
    moveCursor(
      Math.max(0, Math.floor((e.clientY - rect.top) / ch) + s.row),
      Math.max(0, Math.floor((e.clientX - rect.left) / cw) + s.col),
    )
    focusInput()
  }, [moveCursor, focusInput])

  // --- Render visible region ---
  const scroll = scrollRef.current
  const cursor = cursorRef.current
  const { w: cw, h: ch } = charSizeRef.current
  const vp = viewportRef.current
  const cells = cellsRef.current

  const rowEls = []
  for (let r = scroll.row; r < scroll.row + vp.rows; r++) {
    const rowMap = cells.get(r)
    if (!rowMap?.size) continue
    let minCol = Infinity, maxCol = -Infinity
    for (const col of rowMap.keys()) {
      if (col >= scroll.col && col < scroll.col + vp.cols) {
        if (col < minCol) minCol = col
        if (col > maxCol) maxCol = col
      }
    }
    if (minCol === Infinity) continue
    let str = ''
    for (let c = minCol; c <= maxCol; c++) str += rowMap.get(c) ?? ' '
    rowEls.push(
      <div key={r} style={{
        position: 'absolute',
        top: (r - scroll.row) * ch,
        left: (minCol - scroll.col) * cw,
        height: ch,
        lineHeight: `${ch}px`,
        whiteSpace: 'pre',
      }}>
        {str}
      </div>
    )
  }

  const cursorVisible =
    cursor.row >= scroll.row && cursor.row < scroll.row + vp.rows &&
    cursor.col >= scroll.col && cursor.col < scroll.col + vp.cols

  return (
    <div className="app" ref={containerRef} onClick={handleClick}>
      <span className="char-probe" ref={probeRef} aria-hidden="true">{'M'.repeat(10)}</span>
      <textarea ref={hiddenRef} className="hidden-input" defaultValue=" "
        autoComplete="off" autoCorrect="off" autoCapitalize="off"
        spellCheck={false} aria-hidden="true" tabIndex={-1}
      />
      <div className="canvas">
        {rowEls}
        {cursorVisible && (
          <div className="cursor" style={{
            left: (cursor.col - scroll.col) * cw,
            top: (cursor.row - scroll.row) * ch,
            width: cw,
            height: ch,
          }} />
        )}
      </div>

    </div>
  )
}

export default App
