import { useId, useMemo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

export default function MessageMarkdown({ children }: { children: string }) {
  const prefix = useId() + '-'
  const components = useMemo<Components>(() => ({
    table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
    // 消息里的图片只显示替代文本，避免自动向外部地址发起请求。
    img: ({ alt }) => <span className="muted">[图片{alt && '：' + alt}]</span>,
    // clobberPrefix 只区分脚注和回链，标题及其无障碍引用也需要按消息区分。
    h2: ({ node, id, ...props }) => <h2 {...props} id={id && prefix + id} />,
    a: ({ node, href, 'aria-describedby': label, ...props }) => {
      if (!href) return <>{props.children}</>
      if (!href.startsWith('#')) return <a {...props} href={href} target="_blank" rel="noopener noreferrer" />
      // 控制台使用 HashRouter，脚注跳转不能修改当前路由。
      return <a {...props} href={href} aria-describedby={label && prefix + label} onClick={event => {
        event.preventDefault()
        document.getElementById(href.slice(1))?.scrollIntoView({ block: 'nearest' })
      }} />
    },
  }), [prefix])
  return <Markdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}
    remarkRehypeOptions={{ clobberPrefix: prefix, footnoteLabel: '脚注', footnoteBackLabel: '返回正文' }}>
    {children}
  </Markdown>
}
