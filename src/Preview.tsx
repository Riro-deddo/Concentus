import { ChartNoAxesColumn, FileCheck2, FileText } from 'lucide-react'
import { display, sources, type Mode, type Slot } from './data'
import { Logo } from './ui'

export function ModeIcon({ mode }: { mode: Mode }) {
  return (
    <svg className="route" viewBox="0 0 56 40" fill="none" stroke="currentColor" strokeWidth="2.2">
      {mode === 'parallel' ? (
        <>
          <path d="M14 20h4C32 20 20 6 35 6h6M18 20C32 20 20 34 35 34h6" />
          <circle cx="8" cy="20" r="5.5" />
          <circle cx="47" cy="6" r="5.2" />
          <circle cx="47" cy="34" r="5.2" />
        </>
      ) : (
        <>
          <path d={mode === 'relay' ? 'M13 20h9m12 0h9' : 'M13 20h30'} />
          <circle cx="7" cy="20" r="5.7" />
          <circle cx="49" cy="20" r="5.7" />
          {mode === 'relay' && <circle cx="28" cy="20" r="5.7" />}
        </>
      )}
    </svg>
  )
}

function Wire({ count, flip = false }: { count: number; flip?: boolean }) {
  return (
    <div className={'wire' + (flip ? ' flip' : '')} aria-hidden>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        {Array.from({ length: count }, (_, i) => {
          const y = (100 * (i + 0.5)) / count
          return <path key={i} d={'M0 50 C50 50 50 ' + y + ' 100 ' + y} vectorEffect="non-scaling-stroke" />
        })}
      </svg>
    </div>
  )
}

export function Preview({ mode, steps }: { mode: Mode; steps: Slot[] }) {
  const relay = mode === 'relay'
  const pair = mode === 'parallel'
  return (
    <section className="preview">
      <h3>执行预览</h3>
      {!steps.length ? (
        <div className="empty-graph">选择参与模型，查看任务路径</div>
      ) : (
        <div className={'graph' + (relay ? ' sequence' : '') + (relay && steps.length > 3 ? ' long' : '')}>
          <div className="node source">
            <FileText />
            <span>任务输入</span>
          </div>
          {relay ? (
            steps.map((s, i) => (
              <div className="link" key={s.id}>
                <Wire count={1} />
                <div className="node model" title={display(s)}>
                  <Logo id={s.provider} />
                  <span>
                    {i + 1}. {s.model || sources[s.provider].name}
                  </span>
                </div>
              </div>
            ))
          ) : (
            <>
              <Wire count={steps.length} />
              <div className="stack">
                {steps.map((s) => (
                  <div className="lane" key={s.id}>
                    <div className="node model" title={display(s)}>
                      <Logo id={s.provider} />
                      <span>{s.model || sources[s.provider].name}</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          <Wire count={relay ? 1 : steps.length} flip />
          <div className="node target">
            {pair ? <ChartNoAxesColumn /> : <FileCheck2 />}
            <span>{pair ? '对比结果' : '最终结果'}</span>
          </div>
        </div>
      )}
    </section>
  )
}
