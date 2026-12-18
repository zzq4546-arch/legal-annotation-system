import { statusLabel } from './WorkspaceSwitcher'
export function ProjectStatusBanner({ status }: { status?: string }) {
  if (!status || status === 'IN_PROGRESS') return null
  return <div className={'project-state-banner state-' + status.toLowerCase()} role="status">
    <strong>{statusLabel(status)}</strong>：{status === 'PAUSED' ? '项目已由负责人暂停，已保存内容保留；恢复后可继续编辑。' : status === 'ARCHIVED' ? '项目已归档，研究数据只读，历史成果与来源保留。' : status === 'DRAFT' ? '项目仍在筹备中，请由负责人完成启动。' : status === 'COMPLETED' ? '项目已完成，仅允许查看与归档操作。' : '当前项目暂不可编辑。'}
  </div>
}
