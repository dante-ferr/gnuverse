import type { ReactNode } from 'react'

/** Full-height room chrome, same as the Open Pipeline room. */
export default function MuralRoomLayout({ children }: { children: ReactNode }) {
  return <div className="pipeline-game-root">{children}</div>
}
