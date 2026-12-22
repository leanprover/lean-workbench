'use client'

import '@/app/components/Modal.css'

import { STANDARD_TOOLCHAIN_ID_RE, toolchainHasModules } from '@leanprover/workbench-shared'
import { useRouter } from 'next/navigation'
import { startTransition, use, useState } from 'react'
import { Button, Dialog, DialogTrigger, Heading, Modal } from 'react-aria-components'
import { type Key, Tab, TabList, TabPanel, TabPanels, Tabs } from 'react-aria-components'

import { CatchySuspense } from '@/app/components/CatchySuspense'
import { ErrorBox } from '@/app/components/ErrorBox'
import { QuickFilterInput, useQuickFilter } from '@/app/components/QuickFilterInput'
import { TrackedCommandForm } from '@/app/components/TrackedCommandForm'
import { useServerAction, useThrowingSWR } from '@/lib/client/util'
import { availableTemplateSchemas, doTemplateCreation, editTemplateMetadata } from '@/lib/server/adminActions'
import { type TemplateInfo } from '@/lib/server/projectTemplate'

interface TemplateManagementProps {
  templatesPromise: Promise<TemplateInfo[]>
  installedToolchainsPromise: Promise<string[]>
}

export function TemplateManagement(props: TemplateManagementProps) {
  const router = useRouter()
  const templates = use(props.templatesPromise)
  const installedStandardToolchains = use(props.installedToolchainsPromise).filter(tc => toolchainHasModules(tc))
  const { filter, matchesFilter } = useQuickFilter()

  return (
    <>
      <div className='filter'>
        <QuickFilterInput description='Filter templates' filter={filter} />
      </div>
      {templates.filter(template => template.visible).length === 0 && (
        <ErrorBox>There are no user-visible templates. Users will be unable to create new projects.</ErrorBox>
      )}
      <TemplateManagementList templates={templates} matchesFilter={matchesFilter} />
      <TrackedCommandForm
        streamCommandKey='create-template'
        scope='admin'
        trackedCommandAction={doTemplateCreation}
        title='+ Create template'
        successAction={() => router.refresh()}
      >
        <CatchySuspense loading={<p>Loading available toolchains&hellip;</p>}>
          <TemplateCreationForm installedToolchains={installedStandardToolchains} />
        </CatchySuspense>
      </TrackedCommandForm>
    </>
  )
}

function TemplateManagementList(props: { templates: TemplateInfo[]; matchesFilter: (text: string) => boolean }) {
  const filtered = props.templates
    .filter(
      template =>
        props.matchesFilter(template.name) ||
        props.matchesFilter(template.description) ||
        props.matchesFilter(template.id),
    )
    .toSorted((a, b) => a.id.localeCompare(b.id))
  if (props.templates.length === 0) return null // "No visible templates" warning already given above
  if (filtered.length === 0) return <p className='empty'>No templates match the filter.</p>
  return (
    <ul className='action-list scroll-region'>
      {filtered.map(template => (
        <TemplateRow key={template.id} {...template} />
      ))}
    </ul>
  )
}

function TemplateRow(props: TemplateInfo) {
  const router = useRouter()
  const [isModalOpen, setIsModalOpen] = useState(false)

  return (
    <li>
      <div>
        <div>
          {props.name}
          {!props.visible && <em> (hidden)</em>}
        </div>
        {props.description && <div className='subinfo'>{props.description}</div>}
      </div>
      <div className='secondary' title={props.id}>
        <span>ID {props.id}</span>
      </div>
      <div className='actions'>
        <DialogTrigger isOpen={isModalOpen} onOpenChange={setIsModalOpen}>
          <Button>Edit</Button>
          <Modal isDismissable>
            <Dialog>
              <Heading slot='title'>Edit Template {props.id}</Heading>
              <TemplateEditForm
                {...props}
                onSuccess={() => {
                  router.refresh()
                  setIsModalOpen(false)
                }}
              />
            </Dialog>
          </Modal>
        </DialogTrigger>
      </div>
    </li>
  )
}

function TemplateEditForm(props: TemplateInfo & { onSuccess: () => void }) {
  const [editError, editAction, editPending] = useServerAction(editTemplateMetadata, props.onSuccess)

  return (
    <form
      // Prevent form clearing without resorting to fully-controlled components:
      // https://github.com/react/react/issues/29034#issuecomment-2873390387
      onSubmit={event => {
        event.preventDefault()
        startTransition(() => editAction(new FormData(event.currentTarget)))
      }}
    >
      <input type='hidden' name='id' value={props.id} />
      <label>
        Name (required)
        <input disabled={editPending} type='text' name='name' defaultValue={props.name} />
      </label>
      <label>
        Description (optional)
        <input disabled={editPending} type='text' name='description' defaultValue={props.description} />
      </label>

      <label className='checkbox'>
        <input disabled={editPending} type='checkbox' name='projectVisible' defaultChecked={props.visible} /> Template
        appears in project creation menu
      </label>

      <div className='actions'>
        <Button isDisabled={editPending} className='primary' type='submit'>
          Submit
        </Button>
        <Button isDisabled={editPending} slot='close'>
          Close
        </Button>
      </div>

      <div role='alert' style={{ color: '#dc2626' }}>
        {editError}
      </div>
    </form>
  )
}

function TemplateCreationForm(props: { installedToolchains: string[] }) {
  const [toolchain, setToolchain] = useState(props.installedToolchains[0])
  const m = toolchain?.match(STANDARD_TOOLCHAIN_ID_RE)
  const { data: schemas } = useThrowingSWR(
    `toolchain-schema-${m?.[1]}-${m?.[2]}`,
    async () => {
      if (!toolchain) return []
      const schemaIds = await availableTemplateSchemas(toolchain)
      return schemaIds.map(key => {
        switch (key) {
          case 'basic':
            return { key, name: 'Basic Lean template' }
          case 'mathlib':
            return { key, name: 'Mathlib template' }
          case 'cslib':
            return { key, name: 'CSLib template' }
          case 'verso-manual':
            return { key, name: 'Verso manual' }
          default:
            return { key, name: `Template ${key}` }
        }
      })
    },
    {
      fallbackData: [{ key: 'basic', name: 'Loading…' } as const],
      revalidateIfStale: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  )
  const [tab, setTab] = useState<Key>(toolchain ? 'schema' : 'gitRepo')

  return (
    <Tabs selectedKey={tab} onSelectionChange={setTab} disabledKeys={toolchain ? [] : ['schema']}>
      <TabList aria-label='Template Type'>
        <Tab id='schema'>Pre-defined Lean template</Tab>
        <Tab id='gitRepo'>Template from Git repository</Tab>
      </TabList>
      <TabPanels>
        <TabPanel id='schema' shouldForceMount>
          <input type='hidden' name='type' value={tab} />
          <label>
            Installed toolchain:{' '}
            <select name='toolchain' value={toolchain} onChange={e => setToolchain(e.target.value)} className='roomy'>
              {props.installedToolchains
                .map(tc => tc.match(STANDARD_TOOLCHAIN_ID_RE)!)
                .map(([all, _type, tag]) => (
                  <option key={all} value={all}>
                    {tag}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Template schema:{' '}
            <select name='schema' className='roomy'>
              {schemas.map(({ key, name }) => (
                <option value={key} key={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Read-only dependencies: <input type='checkbox' name='readOnlyDepsSchema'></input>
          </label>
        </TabPanel>
        <TabPanel id='gitRepo' shouldForceMount>
          <label>
            Git repository: <input type='text' name='gitRepo' style={{ width: '100%' }} />
          </label>
          <label>
            Git tag: <input type='text' name='gitRef' defaultValue='main' />
          </label>
          <label>
            Template id: <input type='text' name='templateId' placeholder='e.g. simple-template-v2' />
          </label>
          <label>
            Template name: <input type='text' name='templateName' placeholder='e.g. My Simple Template' />
          </label>
          <label>
            Read-only dependencies: <input type='checkbox' name='readOnlyDepsGit'></input>
          </label>
        </TabPanel>
      </TabPanels>
    </Tabs>
  )
}
