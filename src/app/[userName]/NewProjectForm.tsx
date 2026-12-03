'use client'

import { ALPHANUM_NAME_RE } from '@leanprover/workbench-shared'
import friendlyWords from 'friendly-words'
import { useRouter } from 'next/navigation'
import { startTransition, useEffect, useState } from 'react'

import { useServerAction } from '@/lib/client/util'
import { type TemplateInfo } from '@/lib/server/projectTemplate'

import { createProject } from './actions'

interface NewProjectProps {
  userName: string
  existing: string[]
  templates: TemplateInfo[]
}

function generateSuggestion() {
  const predicate = friendlyWords.predicates[Math.floor(Math.random() * friendlyWords.predicates.length)]!
  const object = friendlyWords.objects[Math.floor(Math.random() * friendlyWords.objects.length)]
  return `${predicate}-${object}`
}

export function NewProjectForm(props: NewProjectProps) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [suggestion, setSuggestion] = useState('')

  const [createError, createAction, createPending] = useServerAction(createProject, ({ name }) => {
    router.refresh()
    startTransition(() => {
      setOpen(false)
      router.push(`/${props.userName}/${encodeURIComponent(name)}`)
    })
  })

  if (!open) {
    return (
      <div style={{ marginTop: 16 }}>
        <button className='primary' onClick={() => setOpen(true)}>
          + New project
        </button>
      </div>
    )
  }

  return (
    <form action={createAction} className='new-project' style={{ marginTop: 16 }}>
      <div className='template-selector'>
        <NewProjectSelection {...props} createPending={createPending} setSuggestion={setSuggestion} />
      </div>
      <input type='hidden' name='nameSuggestion' value={suggestion} />
      <label style={{ fontSize: '14px' }}>
        Project name (letters, digits, hyphens, underscores)
        <input
          name='projectName'
          type='text'
          placeholder={suggestion}
          maxLength={100}
          disabled={createPending}
          autoFocus
        />
      </label>
      {createError && <div style={{ color: '#dc2626', fontSize: 13, marginBottom: 8 }}>{createError}</div>}
      <div>
        <button type='submit' disabled={createPending}>
          Create
        </button>
        <button type='button' onClick={() => setOpen(false)} disabled={createPending} style={{ marginLeft: 8 }}>
          Cancel
        </button>
      </div>
    </form>
  )
}

interface NewProjectSelectionProps extends NewProjectProps {
  createPending: boolean
  setSuggestion: (suggestion: string) => void
}

function NewProjectSelection({ existing, templates, createPending, setSuggestion }: NewProjectSelectionProps) {
  const [friendlySuggestion] = useState(() => generateSuggestion())
  const [chosenTemplate, setChosenTemplate] = useState<string | undefined>(templates[0]?.id)

  useEffect(() => {
    if (
      !chosenTemplate ||
      !chosenTemplate.match(ALPHANUM_NAME_RE) ||
      existing.some(projectName => projectName.toLowerCase() === chosenTemplate.toLowerCase())
    ) {
      setSuggestion(friendlySuggestion)
    } else {
      setSuggestion(chosenTemplate) // only undefined if `chosenTemplate` is
    }
  }, [friendlySuggestion, chosenTemplate, existing, setSuggestion])

  if (!chosenTemplate) {
    return <>No project templates are available</>
  }

  return (
    <>
      <input type='hidden' name='template' value={chosenTemplate} />
      {templates.map(t => (
        <button
          key={t.id}
          type='button'
          className={`template-option ${chosenTemplate === t.id ? 'selected' : ''}`}
          onClick={() => setChosenTemplate(t.id)}
          disabled={createPending}
        >
          <strong>{t.name}</strong>
          <span>{t.description}</span>
        </button>
      ))}
    </>
  )
}
