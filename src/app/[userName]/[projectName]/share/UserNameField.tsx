'use client'

import { ComboBox, Input, ListBox, ListBoxItem, Popover } from 'react-aria-components'
import useSWR from 'swr'

import { AvatarIcon } from '@/app/components/AvatarIcon'
import { useDebounced } from '@/lib/client/util'

import { searchUsers } from './actions'

/** Shortest input for which matching usernames are suggested. */
const MIN_QUERY_LENGTH = 2

/** How long typing must pause before suggestions are fetched. */
const SEARCH_DELAY_MS = 250

type Match = Awaited<ReturnType<typeof searchUsers>>[number]

interface UserNameFieldProps {
  userName: string
  projectName: string
  value: string
  onChange: (value: string) => void
  isDisabled: boolean
}

/** A username text field, submitted as `targetUserName`,
 * that suggests users the project could be shared with. */
export function UserNameField({ userName, projectName, value, onChange, isDisabled }: UserNameFieldProps) {
  const query = value.trim()
  // Server actions run one at a time, so searching on every keystroke would delay other actions.
  const searchQuery = useDebounced(query, SEARCH_DELAY_MS)
  const { data, error, isValidating } = useSWR<Match[], unknown>(
    searchQuery.length >= MIN_QUERY_LENGTH ? ['share-user-search', userName, projectName, searchQuery] : null,
    () => searchUsers({ userName, projectName, query: searchQuery }),
    { keepPreviousData: true },
  )
  const longEnough = query.length >= MIN_QUERY_LENGTH
  // Results may be for an earlier query; keep only those that still match what's typed.
  // Suggestions are optional (any username can be typed), so a failed search just shows none.
  const matches =
    (longEnough && !error && data?.filter(user => user.name.toLowerCase().includes(query.toLowerCase()))) || []
  const searching = searchQuery !== query || isValidating

  return (
    <ComboBox
      aria-label='Username'
      name='targetUserName'
      inputValue={value}
      onInputChange={onChange}
      items={matches}
      allowsCustomValue
      isRequired
      isDisabled={isDisabled}
      // Open as soon as the query is long enough, showing a spinner until results arrive.
      allowsEmptyCollection={longEnough}
      style={{ overflowX: 'visible', textBox: 'normal' }}
    >
      <Input placeholder='Username' style={{ width: '100%' }} />
      <Popover className='dropdown-popover' placement='bottom start' style={{ width: 'var(--trigger-width)' }}>
        {/* Items are cached until `items` changes; `query` must also re-render their highlighting. */}
        <ListBox
          className='user-options'
          dependencies={[query]}
          renderEmptyState={() => (
            <div className='user-options-empty'>
              {searching ? <span className='command-spinner' aria-label='Searching' /> : 'No matching users'}
            </div>
          )}
        >
          {(user: Match) => (
            <ListBoxItem id={user.name} textValue={user.name}>
              <AvatarIcon user={user} size={20} />
              {user.displayName}
              <code>
                <Highlighted text={user.name} query={query} />
              </code>
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  )
}

/** {@link text} with the first case-insensitive occurrence of {@link query} underlined. */
function Highlighted({ text, query }: { text: string; query: string }) {
  const start = text.toLowerCase().indexOf(query.toLowerCase())
  if (start < 0) return text
  const end = start + query.length
  // A single element, so that a flex parent doesn't put gaps between the pieces.
  return (
    <span>
      {text.slice(0, start)}
      <u>{text.slice(start, end)}</u>
      {text.slice(end)}
    </span>
  )
}
