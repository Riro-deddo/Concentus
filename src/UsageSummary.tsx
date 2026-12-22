import { ChevronRight } from 'lucide-react'
import { usageReport, usageTableMarkdown } from '../shared/usage-summary.mjs'
import { display, runRows, type Run } from './data'
import { language } from './i18n'
import './usage-summary.css'

function reportFor(run: Run) {
  return usageReport(run, runRows(run), display, language())
}

export function usageMarkdown(run: Run) {
  return usageTableMarkdown(reportFor(run))
}

export function UsageSummary({ run }: { run: Run }) {
  const report = reportFor(run)
  if (!report) return null
  const { title, columns, groups, total, help } = report
  return (
    <details key={run.id} className="usage-summary">
      <summary>
        <span>
          <ChevronRight aria-hidden />
          {title}
        </span>
        <span>
          {columns[2]} {total[2]}
        </span>
        <span>
          {columns[3]} {total[3]}
        </span>
      </summary>
      <table aria-label={title}>
        <thead>
          <tr>
            {columns.map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map(([name, ...values], i) => (
            <tr key={i}>
              <th scope="row">{name}</th>
              {values.map((n, j) => (
                <td key={j}>{n}</td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{total[0]}</th>
            {total.slice(1).map((n, i) => (
              <td key={i}>{n}</td>
            ))}
          </tr>
        </tfoot>
      </table>
      <p>{help}</p>
    </details>
  )
}
