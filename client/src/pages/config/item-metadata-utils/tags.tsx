import { ManageValues } from './manage-values'

/** Legacy `pages/config/item-metadata-utils/tags.vue`. Non-admins are redirected by the route. */
export function Page() {
  return <ManageValues kind="tag" />
}
