import type { User } from '../src/session'
import { ProjectSetupWizard } from './ProjectSetupWizard'
export function CreateProjectLayer({ open, user, onClose, onDone }: { open: boolean; user: User | null; onClose: () => void; onDone: (projectId: string) => void }) {
  if (!open || !user) return null
  return <ProjectSetupWizard user={user} onClose={onClose} onDone={onDone}/>
}
export function NoticeLine({ notice }: { notice: string }) {
  return notice ? <div role="alert">{notice}</div> : null
}
