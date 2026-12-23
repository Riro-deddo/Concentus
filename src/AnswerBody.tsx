import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, CodeXml, Copy, Text } from 'lucide-react'
import { marked, type MarkedToken, type Token, type Tokens } from 'marked'
import { language, t } from './i18n'
import './answer.css'

function CodeBlock({ block }: { block: Tokens.Code }) {
  const [status, setStatus] = useState<'copied' | 'manual'>()
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(undefined), 1600)
    return () => clearTimeout(timer)
  }, [status])

  async function copy() {
    try {
      await navigator.clipboard.writeText(block.text)
      setStatus('copied')
    } catch {
      setStatus('manual')
    }
  }

  const name = block.lang?.split(/\s+/)[0]
  return (
    <div className="answer-code">
      <div className="answer-code-bar">
        <span>{name && /^[\w.+#-]{1,32}$/.test(name) ? name : t('代码', 'Code')}</span>
        <button type="button" className="copy" onClick={copy}>
          {status === 'copied' ? <Check /> : <Copy />}
          {status === 'copied'
            ? t('已复制', 'Copied')
            : status === 'manual'
              ? t('请手动复制', 'Copy manually')
              : t('复制代码', 'Copy code')}
        </button>
      </div>
      <pre tabIndex={0}>
        <code>{block.text}</code>
      </pre>
    </div>
  )
}

function destination(link: Tokens.Link) {
  // GFM adds http:// to bare www. addresses. Require an explicit scheme instead.
  if (link.autolink && !/^https?:\/\//i.test(link.text)) return
  if (!/^https?:\/\/[^/\\\s]/i.test(link.href) || /[\u0000-\u001f\\]/.test(link.href)) return
  try {
    const url = new URL(link.href)
    if (url.hostname === 'side-browser.concentus.invalid') return
    if (!url.username && !url.password) return url
  } catch {
    // An invalid link is still useful as plain text.
  }
}

// Model output is untrusted. Use only the lexer and construct a fixed set of
// React elements. No model-supplied HTML, attributes, styles or media loads.
function formatAnswer(text: string) {
  if (text.length > 64_000) return
  // Extremely wide tables can expand into many padded cells during lexing.
  // Keep resource limits independent of the model's output token budget.
  if (text.includes('|')) {
    const lines = text.split('\n')
    const widest = lines.reduce((max, line) => Math.max(max, line.split('|').length), 0)
    if (widest * lines.length > 64_000) return
  }
  let remaining = 5000
  function render(tokens: Token[], depth = 0): ReactNode[] {
    remaining -= tokens.length
    if (depth > 24 || remaining < 0) throw Error('Formatting limit')
    const children = (items: Token[]) => render(items, depth + 1)
    return tokens.map((item, i) => {
      const token = item as MarkedToken
      switch (token.type) {
        case 'space':
        case 'def':
          return null
        case 'text':
          return token.tokens ? children(token.tokens) : token.text
        case 'escape':
          return token.text
        case 'br':
          return <br key={i} />
        case 'hr':
          return <hr key={i} />
        case 'heading': {
          const Heading = token.depth === 1 ? 'h4' : token.depth === 2 ? 'h5' : 'h6'
          return <Heading key={i}>{children(token.tokens)}</Heading>
        }
        case 'paragraph':
          return <p key={i}>{children(token.tokens)}</p>
        case 'blockquote':
          return <blockquote key={i}>{children(token.tokens)}</blockquote>
        case 'strong':
        case 'em':
        case 'del': {
          const Tag = token.type
          return <Tag key={i}>{children(token.tokens)}</Tag>
        }
        case 'codespan':
          return <code key={i}>{token.text}</code>
        case 'code':
          return <CodeBlock key={i} block={token} />
        case 'list':
          return token.ordered ? (
            <ol key={i} start={typeof token.start === 'number' ? token.start : undefined}>
              {children(token.items)}
            </ol>
          ) : (
            <ul key={i}>{children(token.items)}</ul>
          )
        case 'list_item':
          return <li key={i}>{children(token.tokens)}</li>
        case 'checkbox':
          return token.checked ? '☑ ' : '☐ '
        case 'link': {
          const url = destination(token)
          if (!url) return token.raw
          return (
            <a key={i} href={url.href} title={url.href} rel="noopener noreferrer nofollow" target="_blank">
              <bdi>{token.text || url.href}</bdi>
              {token.text && !token.autolink && token.text !== token.href && (
                <bdi className="answer-domain" dir="ltr">
                  {' '}
                  ↗ {url.host}
                </bdi>
              )}
            </a>
          )
        }
        case 'table': {
          if ((token.rows.length + 1) * token.header.length > 2000) throw Error('Table limit')
          const cells = (row: Tokens.TableCell[]) =>
            row.map((cell, j) => {
              const Cell = cell.header ? 'th' : 'td'
              return (
                <Cell key={j} scope={cell.header ? 'col' : undefined} data-align={cell.align}>
                  {children(cell.tokens)}
                </Cell>
              )
            })
          return (
            <div key={i} className="answer-table" tabIndex={0} role="region" aria-label={t('表格', 'Table')}>
              <table>
                <thead>
                  <tr>{cells(token.header)}</tr>
                </thead>
                <tbody>
                  {token.rows.map((row, j) => (
                    <tr key={j}>{cells(row)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        default:
          return token.raw
      }
    })
  }

  try {
    const blocks = marked.lexer(text, { gfm: true, breaks: true })
    const rich = blocks.some((block) =>
      block.type === 'paragraph'
        ? block.tokens?.some((item) => item.type !== 'text' && item.type !== 'br')
        : !['space', 'html', 'def'].includes(block.type),
    )
    if (rich) return render(blocks)
  } catch {
    // A malformed or complex response remains available verbatim.
  }
}

export function AnswerBody({ text }: { text: string }) {
  const [original, setOriginal] = useState(false)
  const lang = language()
  const formatted = useMemo(() => formatAnswer(text), [text, lang])
  if (!formatted) return <pre className="turn-text">{text}</pre>
  return (
    <>
      {original ? (
        <pre className="turn-text">{text}</pre>
      ) : (
        <div className="turn-text answer-markdown">{formatted}</div>
      )}
      <button type="button" className="copy answer-toggle" onClick={() => setOriginal(!original)}>
        {original ? <Text /> : <CodeXml />}
        {original ? t('排版', 'Formatted') : t('原文', 'Original')}
      </button>
    </>
  )
}
