/** A link to a project's app view, shown beside the project's name. */
export function AppLink({ url }: { url: string | undefined }) {
  if (!url) return null
  // A plain link, since the app view redirects to another origin.
  return (
    <>
      {' · '}
      <a href={url}>App</a>
    </>
  )
}
