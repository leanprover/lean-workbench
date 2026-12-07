'use client'

import '@/css/simpletty.css'

import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import {
  type TrackedCommandEvent,
  type TrackedCommandExit,
  type TrackedCommandScope,
  trackedCommandStreamUrl,
  zTrackedCommandEvent,
} from '@/lib/util'

interface SimpleTTYProps {
  streamingCommandKey: string
  scope: TrackedCommandScope
  onExit?: (exit: TrackedCommandExit) => void
}

/*
 * This state representation only allows the simplest of terminal operations:
 * `\r`, `\n`, and `\b`; moving to a column (`ESC [ G`) and erasing within the line (`ESC [ K`);
 * and bold and the 16 basic foreground colors (`ESC [ … m`).
 * Other escape sequences are recognized and dropped.
 *
 * A sequence can be split across chunks of output,
 * so the `running` state holds the part of one received so far.
 * The recognizer is a simplification of https://vt100.net/emu/dec_ansi_parser.
 */

/** One character on the terminal, and the CSS classes of its style. */
interface Cell {
  ch: string
  cls: string
}

const BLANK: Cell = { ch: ' ', cls: '' }

/** A finished line, as runs of characters in one style. */
type Line = { text: string; cls: string }[]

/** Text attributes set by SGR (`ESC [ … m`) sequences. */
interface Sgr {
  bold: boolean
  /** Index into the 16 basic colors, or `null` for the default. */
  fg: number | null
}

const PLAIN: Sgr = { bold: false, fg: null }

function sgrClass({ bold, fg }: Sgr): string {
  return [bold && 'tty-bold', fg !== null && `tty-fg${fg}`].filter(Boolean).join(' ')
}

/** Apply the parameters of one SGR sequence. */
function applySgr(sgr: Sgr, params: string): Sgr {
  const codes = params.split(';').map(code => (code === '' ? 0 : Number(code)))
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!
    if (code === 0) sgr = PLAIN
    else if (code === 1) sgr = { ...sgr, bold: true }
    else if (code === 22) sgr = { ...sgr, bold: false }
    else if (code >= 30 && code <= 37) sgr = { ...sgr, fg: code - 30 }
    else if (code >= 90 && code <= 97) sgr = { ...sgr, fg: code - 90 + 8 }
    else if (code === 39) sgr = { ...sgr, fg: null }
    // Extended colors are unsupported, but their arguments must not be read as codes.
    else if (code === 38 || code === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0
  }
  return sgr
}

/** Longest escape sequence buffered before it is abandoned as malformed. */
const MAX_ESCAPE_LENGTH = 32

/** Whether `seq`, what has followed an ESC so far, completes an escape sequence:
 * a CSI (`[`, then parameters, then a final byte in `@`–`~`),
 * a character set designation (one of `()*+` and one more character),
 * or any other single character. */
function escapeComplete(seq: string): boolean {
  if (seq.length > MAX_ESCAPE_LENGTH) return true
  if (seq.startsWith('[')) return seq.length >= 2 && /[@-~]$/.test(seq)
  if ('()*+'.includes(seq[0]!)) return seq.length >= 2
  return seq.length >= 1
}

function toLine(cells: Cell[]): Line {
  const line: Line = []
  for (const { ch, cls } of cells) {
    const last = line.at(-1)
    if (last?.cls === cls) last.text += ch
    else line.push({ text: ch, cls })
  }
  return line
}

/** Lines are immutable once finished, so memoizing on them spares re-rendering the backscroll. */
const LineView = memo(function LineView({ line }: { line: Line }) {
  return line.map((run, i) => (
    <span key={i} className={run.cls || undefined}>
      {run.text}
    </span>
  ))
})

/**
 * SimpleTTY is a representation of terminal output, with minimal support for
 * control sequences. It cooperates with the "streaming commands"
 * infrastructure that stores terminal output and sends it to users with
 * Server-Sent Events.
 *
 * The auto-reconnection features of SSE are disabled; instead, an explicit
 * user action is needed to reconnect.
 */
export function SimpleTTY(props: SimpleTTYProps) {
  const [attempt, setAttempt] = useState(0)
  return <SimpleTTYSession key={attempt} reload={() => setAttempt(attempt => attempt + 1)} {...props} />
}

type Progress = null | { currentStep: number; numSteps: number; name: string }
type SimpleTTYState = (
  | { type: 'loading'; buffer: never[]; progress: null }
  | { type: 'no-stream'; buffer: never[]; progress: null }
  | {
      type: 'running'
      tail: Cell[]
      cursor: number /* 0 <= cursor <= tail.length */
      /** What has followed an unfinished escape sequence's ESC, or `null` outside one. */
      escape: string | null
      sgr: Sgr
    }
  | { type: 'disconnected' }
  | { type: 'done'; buffer: Line[]; exit: TrackedCommandExit }
) & { buffer: Line[]; unexpectedError: boolean; progress: Progress }

/**
 * Custom hook: establish and maintain a connection to the streaming command source for a given
 * key, and return a SimpleTTYState and bonus unexpectedError signal
 */
function useTerminalConnection(
  streamingCommandKey: string,
  scope: TrackedCommandScope,
  onExit?: (exit: TrackedCommandExit) => void,
) {
  const incomingEventMessages = useRef<TrackedCommandEvent[]>([])
  const animationRequest = useRef<ReturnType<typeof requestAnimationFrame> | undefined>(undefined)
  const [state, setState] = useState<SimpleTTYState>({
    type: 'loading',
    buffer: [],
    unexpectedError: false,
    progress: null,
  })

  // Hand-rolled useEffectEvent
  const handleExit = useRef<undefined | ((exit: TrackedCommandExit) => void)>(onExit)
  useEffect(() => {
    handleExit.current = onExit
  }, [onExit])

  const updater = useCallback(() => {
    animationRequest.current = undefined
    const messages = incomingEventMessages.current
    incomingEventMessages.current = []
    setState((oldState: SimpleTTYState): SimpleTTYState => {
      let unexpectedError = oldState.unexpectedError
      let termBuffer: Line[], termTail: Cell[], termCursor: number, termEscape: string | null, termSgr: Sgr
      let termProgress: Progress = oldState.progress
      if (oldState.type === 'running') {
        termBuffer = oldState.buffer
        termTail = [...oldState.tail]
        termCursor = oldState.cursor
        termEscape = oldState.escape
        termSgr = oldState.sgr
      } else if (oldState.type === 'loading') {
        termBuffer = []
        termTail = []
        termCursor = 0
        termEscape = null
        termSgr = PLAIN
      } else {
        console.error('SimpleTTY animation frame called while in a finished state', oldState, messages.slice(0))
        return { ...oldState, unexpectedError: true }
      }

      /* Perform copy-on-write to make memoization better */
      const appendToBuffer = (line: Line) => {
        if (oldState.type === 'running' && termBuffer === oldState.buffer) {
          return [...oldState.buffer, line]
        } else {
          termBuffer.push(line)
          return termBuffer
        }
      }

      /** Act on a complete escape sequence, given what followed its ESC. */
      const applyEscape = (seq: string) => {
        const csi = seq.match(/^\[([0-9;]*)([@-~])$/)
        if (!csi) return
        const [, params, final] = csi
        if (final === 'm') {
          termSgr = applySgr(termSgr, params!)
        } else if (final === 'G') {
          // Move to a column, counted from 1; Node's `stream.cursorTo` sends this.
          termCursor = Math.max(0, Number(params || '1') - 1)
          while (termTail.length < termCursor) termTail.push(BLANK)
        } else if (final === 'K') {
          // 0 (the default) erases to the end of the line, 1 to its start, and 2 all of it.
          if (params === '' || params === '0') termTail.length = termCursor
          else
            termTail = [...Array<Cell>(termCursor).fill(BLANK), ...(params === '1' ? termTail.slice(termCursor) : [])]
        }
      }

      const finalize = (index: number) => {
        if (index !== messages.length - 1) {
          console.error(`SimpleTTY received more messages after the supposedly-final message`, messages.slice(index))
          unexpectedError = true
        }
        return appendToBuffer(toLine(termTail))
      }

      for (const [index, message] of messages.entries()) {
        switch (message.type) {
          case 'no-stream':
            if (oldState.type === 'loading') {
              return { type: 'no-stream', buffer: oldState.buffer, unexpectedError, progress: oldState.progress }
            } else {
              console.error(`no-stream received after another message`)
              unexpectedError = true
            }
            break
          case 'exit': {
            const buffer = finalize(index)
            return { type: 'done', buffer, exit: message.exit, unexpectedError, progress: termProgress }
          }
          case 'data': {
            for (const ch of message.data) {
              if (termEscape !== null) {
                termEscape += ch
                if (escapeComplete(termEscape)) {
                  applyEscape(termEscape)
                  termEscape = null
                }
              } else if (ch === '\x1b') {
                termEscape = ''
              } else if (ch === '\n') {
                const text = termTail.map(cell => cell.ch).join('')
                const progressMatch = text.match(/^\[\[ progress ([0-9]+)\/([0-9]+) (.*) \]\]$/)
                if (progressMatch) {
                  const [_all, currentStep, numSteps, name] = progressMatch
                  termProgress = { currentStep: Number(currentStep), numSteps: Number(numSteps), name: name! }
                } else {
                  termBuffer = appendToBuffer(toLine(termTail))
                }
                termTail = Array<Cell>(termCursor).fill(BLANK)
              } else if (ch === '\r') {
                termCursor = 0
              } else if (ch === '\b') {
                termCursor = Math.max(0, termCursor - 1)
              } else if (ch >= ' ' || ch === '\t') {
                termTail[termCursor++] = { ch, cls: sgrClass(termSgr) }
              }
              // Other control characters, such as the bell, show nothing.
            }
          }
        }
      }
      return {
        type: 'running',
        buffer: termBuffer,
        tail: termTail,
        cursor: termCursor,
        escape: termEscape,
        sgr: termSgr,
        unexpectedError,
        progress: termProgress,
      }
    })

    // Trigger exit handler when the last message is an exit
    const lastMessage = messages[messages.length - 1]
    if (lastMessage?.type === 'exit') handleExit.current?.(lastMessage.exit)
  }, [])

  useEffect(() => {
    const source = new EventSource(trackedCommandStreamUrl(scope, streamingCommandKey))
    source.onmessage = event => {
      try {
        const data = zTrackedCommandEvent.parse(
          JSON.parse(event.data as string /* EventSources ensure this in practice */),
        )
        incomingEventMessages.current.push(data)
        if (animationRequest.current === undefined) {
          animationRequest.current = requestAnimationFrame(updater)
        }
        if (data.type !== 'data') source.close()
      } catch (err) {
        source.close()
        console.error(`SimpleTTY got an unexpected server response`, err)
        setState(state => ({ ...state, unexpectedError: true }))
      }
    }
    source.onerror = event => {
      if (source.readyState === EventSource.CONNECTING) {
        console.error('Connection to eventsource was interrupted', event)
      } else if (source.readyState === EventSource.CLOSED) {
        console.error('EventSource closed unexpectedly', event)
      } else {
        console.error('Unexpected EventSource error while in the OPEN state', event)
      }
      if (animationRequest.current !== undefined) {
        cancelAnimationFrame(animationRequest.current)
        updater() // Clear out any messages that were received before the error
      }
      setState(oldState => {
        let buffer = oldState.buffer
        if (oldState.type === 'running') buffer = [...oldState.buffer, toLine(oldState.tail)]
        return { type: 'disconnected', buffer, unexpectedError: oldState.unexpectedError, progress: oldState.progress }
      })
      source.close()
    }
    return () => {
      if (animationRequest.current !== undefined) cancelAnimationFrame(animationRequest.current)
      animationRequest.current = undefined
      source.close()

      // Resetting the state *should* only matters for HMR, when the effect gets rerun
      incomingEventMessages.current = []
      setState({ type: 'loading', buffer: [], unexpectedError: false, progress: null })
    }
  }, [scope, streamingCommandKey, updater])

  return state
}

function SimpleTTYSession({ streamingCommandKey, scope, reload, onExit }: SimpleTTYProps & { reload: () => void }) {
  const divRef = useRef<HTMLDivElement>(null)
  const state = useTerminalConnection(streamingCommandKey, scope, onExit)
  const backscroll = useMemo(
    () =>
      state.buffer.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && '\n'}
          <LineView line={line} />
        </Fragment>
      )),
    [state.buffer],
  )

  // Auto-scroller for terminal
  useLayoutEffect(() => {
    const el = divRef.current
    if (el) el.scrollTop = el.scrollHeight
  })

  const className = state.unexpectedError
    ? ' tty-error'
    : state.type === 'loading' || state.type === 'disconnected'
      ? ' tty-loading'
      : state.type !== 'done'
        ? ''
        : state.exit.type === 'success'
          ? ' tty-success'
          : ' tty-error'

  return (
    <div className={`tty${className}`}>
      <TTYStatusMessage state={state} />
      {state.unexpectedError && <div>There was an unexpected error! See log for details.</div>}
      {
        <div ref={divRef} style={{ maxHeight: '200px', overflowY: 'scroll' }}>
          <pre
            style={{
              backgroundColor: '#1a1a2e',
              color: 'oklch(0.85 0.08 150)',
              padding: '0.375rem',
              textWrap: 'wrap',
              wordBreak: 'break-all',
            }}
          >
            {state.type === 'loading' && 'Waiting for process to respond...'}
            {state.type === 'no-stream' && `Cannot connect: there is no process "${streamingCommandKey}"`}
            {backscroll}
            {state.type === 'running' && (
              <>
                {'\n'}
                <LineView line={toLine(state.tail)} />
              </>
            )}
          </pre>
        </div>
      }
      {state.type === 'disconnected' && (
        <div className='followup'>
          <button type='button' onClick={reload}>
            Reconnect
          </button>
        </div>
      )}
    </div>
  )
}

function TTYStatusMessage({ state }: { state: SimpleTTYState }) {
  let icon: ReactNode
  switch (state.type) {
    case 'loading':
    case 'running':
      icon = <span className='command-spinner' />
      break
    case 'no-stream':
    case 'disconnected':
      icon = '⛓️‍💥'
      break
    case 'done':
      icon = state.exit.type === 'success' ? '✅' : '❌'
  }

  const failureMessage =
    state.type === 'done' && state.exit.type !== 'success'
      ? state.exit.type === 'killed'
        ? `Command killed by signal ${state.exit.signal}`
        : `Command exited with non-zero exit code ${state.exit.exitCode}`
      : null

  let message: string
  if (state.progress) {
    const progressMessage = `Step ${state.progress.currentStep} of ${state.progress.numSteps}: ${state.progress.name}`
    switch (state.type) {
      case 'running':
        message = progressMessage
        break
      case 'disconnected':
        message = `${progressMessage} (Disconnected)`
        break
      case 'done':
        message = failureMessage ? `${progressMessage} (${failureMessage})` : 'Command finished successfully'
        break
    }
  } else {
    switch (state.type) {
      case 'loading':
      case 'running':
        message = `Command in progress…`
        break
      case 'no-stream':
        message = `Terminal could not connect`
        break
      case 'disconnected':
        message = `Terminal log disconnected`
        break
      case 'done':
        message = failureMessage ?? 'Command finished successfully'
        break
    }
  }

  let progressAmount = state.progress
    ? Math.min(Math.max(0, state.progress.currentStep - 0.5), state.progress.numSteps)
    : 0
  let progressBar: ReactNode = null
  if (state.progress) {
    if (state.type === 'done' && state.exit.type === 'success') progressAmount = state.progress.numSteps
    progressBar = (
      <div
        className='command-progress-outer'
        role='progressbar'
        aria-valuemin={0}
        aria-valuemax={state.progress.numSteps}
        aria-valuenow={progressAmount}
        style={{
          gridTemplateColumns: `${progressAmount}fr ${state.progress.numSteps - progressAmount}fr`,
        }}
      >
        <div className='command-progress-inner' />
        <div />
      </div>
    )
  }

  return (
    <>
      <div className='command-progress-label'>
        {icon}
        <span>{message}</span>
      </div>
      {progressBar}
    </>
  )
}
