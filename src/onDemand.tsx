import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { t } from './i18n'

// Load once on first use. Avoid a Suspense fallback delaying a local view for
// hundreds of milliseconds when the service has already returned its files.
export function onDemand<P extends object>(
  load: () => Promise<ComponentType<P>>,
  wrap: (content: ReactNode, props: P) => ReactNode = (content) => content,
) {
  let cached: ComponentType<P> | undefined
  let pending: Promise<ComponentType<P>> | undefined
  function prepare() {
    return (pending ??= load().then((view) => (cached = view)))
  }

  function Panel(props: P) {
    const [View, setView] = useState<ComponentType<P> | null | undefined>(() => cached)
    useEffect(() => {
      if (View !== undefined) return
      let mounted = true
      prepare().then(
        (component) => {
          if (mounted) setView(() => component)
        },
        () => {
          if (mounted) setView(null)
        },
      )
      return () => {
        mounted = false
      }
    }, [View])

    if (View) return <View {...props} />
    // A failed import stays local to this panel. Never reload or replay a task automatically.
    const status =
      View === null ? (
        <p className="feature-status" role="alert">
          {t(
            '加载失败，请检查本地服务，在任务结束后刷新页面。',
            'Could not load this feature. Check the local service and reload after tasks finish.',
          )}
        </p>
      ) : (
        <div className="feature-status" role="status">
          <i className="spinner" />
          {t('正在加载…', 'Loading…')}
        </div>
      )
    return wrap(status, props)
  }
  return Object.assign(Panel, { prepare })
}
