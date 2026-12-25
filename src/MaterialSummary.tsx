import './materials.css'
import { display, type Spec } from './data'
import { hasInputs, cascading } from './materialDraft'
import { t } from './i18n'
export function MaterialSummary({ spec }: { spec: Spec }) {
  if (!hasInputs(spec)) return null
  return (
    <section className="material-summary">
      <b>{t('附件与引用', 'Attachments & references')}</b>
      <small>
        {t(
          '展开查看实际发送的文字。共享文字会保存在本机任务历史和断点中。',
          'Expand to inspect the text sent. Shared text is saved in local history and checkpoints.',
        )}
      </small>
      {spec.sharedMaterial && (
        <details>
          <summary>
            {t('全部参与模型', 'All participants')} · {spec.sharedMaterial.length}
          </summary>
          <pre>{spec.sharedMaterial}</pre>
        </details>
      )}
      {spec.steps.map(
        (s, i) =>
          s.material && (
            <details key={i}>
              <summary>
                #{i + 1} {display(s)} · {s.material.length}
              </summary>
              <pre>{s.material}</pre>
            </details>
          ),
      )}
      {cascading(spec) && (
        <p className="material-risk">
          {t(
            '定向资料直接发给指定模型。发言、分工和交接可能引用原文，其他参与者也可能看到。敏感资料请用单模型或独立对比。',
            'Directed material goes to the chosen model. Discussion, assignments and handoffs can repeat it to others. Use single or independent comparison for confidential inputs.',
          )}
        </p>
      )}
    </section>
  )
}
