import type { Run } from './data'
import type { SavedFlow } from '../shared/saved-flows.mjs'
import { question } from '../shared/conversation.mjs'
import { reopensCheckpoint } from '../shared/task-checkpoint.mjs'
import { unreadableHistory } from './historyStore'
import { t } from './i18n'
import { Modal } from './ui'

export type Removal = { kind: 'history'; run?: Run } | { kind: 'recent'; flow?: SavedFlow }

type Props = {
  pendingFlow?: SavedFlow
  cancelFlow: () => void
  applyFlow: (flow: SavedFlow, keep: boolean) => void
  removal?: Removal
  cancelRemoval: () => void
  confirmRemoval: () => void
  history: Run[]
  confirmStorage: boolean
  storage: (allow: boolean) => void
}

export default function TaskDialogs({
  pendingFlow,
  cancelFlow,
  applyFlow,
  removal,
  cancelRemoval,
  confirmRemoval,
  history,
  confirmStorage,
  storage,
}: Props) {
  return (
    <>
      {pendingFlow && (
        <Modal title={t('要保留当前任务内容吗？', 'Keep the current task?')} close={cancelFlow}>
          <p>
            {t(
              '这个组合带有任务内容。保留当前内容会沿用未发送的正文和追问上下文，只切换模型和执行设置。',
              'This preset has its own prompt. Keep your draft and earlier turns to change just the models and execution settings.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => applyFlow(pendingFlow, false)}>
              {t('使用组合内容', 'Use preset prompt')}
            </button>
            <button className="primary" onClick={() => applyFlow(pendingFlow, true)}>
              {t('保留当前内容', 'Keep my draft')}
            </button>
          </div>
        </Modal>
      )}
      {removal && (
        <Modal
          title={
            removal.kind === 'recent'
              ? removal.flow
                ? t('从最近移除这个组合？', 'Remove this setup from Recent?')
                : t('清空最近组合？', 'Clear recent setups?')
              : removal.run
                ? t('删除这条记录？', 'Delete this task?')
                : t('清空所有历史记录？', 'Clear all history?')
          }
          close={cancelRemoval}
        >
          {removal.kind === 'recent' ? (
            <p>
              {t(
                '历史记录和常用组合会保留。下次使用后，搭配会重新出现在「最近」中。',
                'Your history and presets will stay intact. The setup will return to Recent next time you use it.',
              )}
            </p>
          ) : (
            <>
              {removal.run && (
                <p className="summary">
                  {question(removal.run).slice(0, 100)}
                  {question(removal.run).length > 100 && '…'}
                </p>
              )}
              {removal.run && reopensCheckpoint(history, removal.run.id) && (
                <p>
                  {t(
                    '删除这条续跑记录后，可以从上一条未完成记录继续。不会自动调用模型。',
                    'Deleting this continuation makes its previous checkpoint available again. No models will run automatically.',
                  )}
                </p>
              )}
              <p>
                {t('删除后无法恢复。', 'This cannot be undone. ')}
                {removal.run &&
                  t(
                    '由它继续的对话会保留这段问答，需另行删除。',
                    'Later turns keep their own copy of this exchange. Delete them separately. ',
                  )}
                {!removal.run && t('「最近」也会清空。', 'Recent setups will also be cleared. ')}
                {!removal.run &&
                  !!unreadableHistory().length &&
                  t('隔离的记录也将删除。', 'Isolated records will also be deleted. ')}
                {t('常用组合和已导出的文件不受影响。', 'Presets and exported files will stay intact.')}
              </p>
            </>
          )}
          <div className="actions">
            <button className="outline" onClick={cancelRemoval}>
              {t('取消', 'Cancel')}
            </button>
            <button className="outline danger" onClick={confirmRemoval}>
              {removal.kind === 'recent'
                ? removal.flow
                  ? t('确认移除', 'Remove')
                  : t('确认清空', 'Clear')
                : t('确认删除', 'Delete')}
            </button>
          </div>
        </Modal>
      )}
      {confirmStorage && (
        <Modal
          title={t('允许保存这份临时内容？', 'Allow saving this temporary content?')}
          close={() => storage(false)}
        >
          <p>
            {t(
              '改为普通任务后，本次问题、上文和资料可能写入本机草稿、历史和断点。',
              'A regular task can save this question, earlier turns and materials in local drafts, history and checkpoints.',
            )}
          </p>
          <div className="actions">
            <button className="outline" onClick={() => storage(false)}>
              {t('保持临时', 'Keep temporary')}
            </button>
            <button className="primary" onClick={() => storage(true)}>
              {t('允许并转为普通任务', 'Allow and switch')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
