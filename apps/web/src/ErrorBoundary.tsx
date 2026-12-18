import { Component, type ErrorInfo, type ReactNode } from 'react'

type State = { error: Error | null; componentStack: string }

// 页面级错误边界：渲染异常时保留错误信息、组件栈与恢复入口，不能把异常吞掉只留品牌文字。
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, componentStack: '' }

  static getDerivedStateFromError(error: unknown): Pick<State, 'error'> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 同时写入浏览器 Console，便于自动化测试和现场排查。
    console.error('[页面渲染异常]', error, info.componentStack)
    this.setState({ componentStack: info.componentStack || '' })
  }

  private recoverHome = () => {
    this.setState({ error: null, componentStack: '' })
    location.hash = '#/'
  }

  render() {
    const { error, componentStack } = this.state
    if (!error) return this.props.children
    return <main className="entry" data-error-boundary="true">
      <div className="login-panel public-panel wide-public">
        <h1>页面暂时无法显示</h1>
        <p role="alert">页面渲染出现异常，已保留诊断信息。你可以先返回工作空间首页；若问题持续，请把下方信息提供给维护者。</p>
        <details open>
          <summary>诊断信息</summary>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 260, overflow: 'auto' }}>{String(error.message || error)}
{error.stack || ''}
{componentStack}</pre>
        </details>
        <div className="dialog-actions">
          <button type="button" onClick={this.recoverHome}>返回工作空间首页</button>
          <button type="button" className="quiet" onClick={() => location.reload()}>重新加载页面</button>
        </div>
      </div>
    </main>
  }
}
