'use client'

import { useState } from 'react'
import type { GameApi } from '../api/game-api'
import type { Checkpoint, Member, Proposal, RoomGovernance, User } from '../model/types'
import type { PipelineFrame, PipelineRules } from './model/frame'
import { CoreRequirementsSidebar } from './core-requirements-sidebar'
import { RoomDecisions } from './room-decisions'
import { RoomParticipants } from './room-participants'
import { StructurePalette } from './structure-palette'
import { CombinerPlaceControls } from './combiner-place-controls'
import { GameHelpOverlay } from './game-help-overlay'
import styles from '../game-shell.module.css'

export type SidebarPage = 'jogo' | 'participantes' | 'decisoes'

type Props = {
  page: SidebarPage
  onPageChange: (page: SidebarPage) => void
  frame: PipelineFrame | null
  rules: PipelineRules | null
  checkpointSpendCoins?: number
  structureId: string
  onSelectStructure: (id: string) => void
  onRotate?: () => void
  api: GameApi
  roomId: string
  user: User | null
  creatorId: string
  members: Member[]
  proposals: Proposal[]
  checkpoints: Checkpoint[]
  governance: RoomGovernance
  busy?: boolean
  canAdvance?: boolean
  onAdvance?: () => void
  onRefresh: () => Promise<void>
  onError: (message: string) => void
  onOpenTutorial?: () => void
}

const pages: { id: SidebarPage; label: string }[] = [
  { id: 'jogo', label: 'Jogo' },
  { id: 'participantes', label: 'Participantes' },
  { id: 'decisoes', label: 'Decisões' },
]

/** Three-page room sidebar (Jogo, Participantes, Decisões). */
export function RoomSidebar({
  page,
  onPageChange,
  frame,
  rules,
  checkpointSpendCoins,
  structureId,
  onSelectStructure,
  onRotate,
  api,
  roomId,
  user,
  creatorId,
  members,
  proposals,
  checkpoints,
  governance,
  busy,
  canAdvance,
  onAdvance,
  onRefresh,
  onError,
  onOpenTutorial,
}: Props) {
  const [helpOpen, setHelpOpen] = useState(false)

  return (
    <aside className={styles.gameSidebar} aria-label="Painel da sala">
      <div className={styles.sidebarTabRow}>
        <div className={styles.tabs} role="tablist" aria-label="Páginas da sala">
          {pages.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={page === item.id}
              onClick={() => onPageChange(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={styles.gameHelpButton}
          aria-label="Ajuda e controles"
          title="Ajuda"
          onClick={() => setHelpOpen(true)}
        >
          ?
        </button>
      </div>
      {helpOpen ? (
        <GameHelpOverlay
          sandbox={frame?.sandbox === true}
          onClose={() => setHelpOpen(false)}
          onOpenTutorial={
            onOpenTutorial
              ? () => {
                  setHelpOpen(false)
                  onOpenTutorial()
                }
              : undefined
          }
        />
      ) : null}
      <div className={styles.sidebarPage} role="tabpanel">
        {page === 'jogo' ? (
          <div className={styles.sidebarPageStack}>
            <StructurePalette
              frame={frame}
              rules={rules}
              selectedStructureId={structureId}
              onSelectStructure={onSelectStructure}
              onRotate={onRotate}
            />
            <CombinerPlaceControls structureId={structureId} />
            <CoreRequirementsSidebar frame={frame} rules={rules} />
          </div>
        ) : null}
        {page === 'participantes' ? (
          <RoomParticipants
            api={api}
            roomId={roomId}
            user={user}
            creatorId={creatorId}
            members={members}
            collaborators={frame?.collaborators ?? []}
            spentByUserId={frame?.spentByUserId}
            busy={busy}
            onRefresh={onRefresh}
            onError={onError}
          />
        ) : null}
        {page === 'decisoes' ? (
          <RoomDecisions
            api={api}
            roomId={roomId}
            user={user}
            creatorId={creatorId}
            members={members}
            proposals={proposals}
            checkpoints={checkpoints}
            governance={governance}
            rules={rules}
            checkpointSpendCoins={checkpointSpendCoins}
            busy={busy}
            canAdvance={canAdvance}
            onAdvance={onAdvance}
            onRefresh={onRefresh}
            onError={onError}
          />
        ) : null}
      </div>
    </aside>
  )
}
