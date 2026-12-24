/** Placeholder for a legacy page whose area task has not ported it yet; the owner overwrites the page file. */
export function PageStub({ name }: { name: string }) {
  return (
    <div className="page p-8 text-gray-300" data-page-stub={name}>
      <p className="font-mono text-sm">pages/{name}.vue</p>
    </div>
  )
}
