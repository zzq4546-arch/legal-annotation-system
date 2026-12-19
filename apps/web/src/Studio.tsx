const strokes: Record<string,string> = {
  我的任务:'M8 5H5v16h14V5h-3 M9 3h6v4H9z M8 13l3 3 5-6',
  文书导入:'M13 3H5v18h14V9l-6-6v6h6 M12 18v-6m-3 3 3-3 3 3',
  批量导入:'M3 8l9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  归档导入:'M3 4h18v5H3z M5 9v11h14V9 M10 13h4',
  任务轮次:'M4 5h4v4H4z M4 15h4v4H4z M12 7h8 M12 17h8 M6 10v4',
  学情分析:'M3 4v17h18 M8 16V9 M13 16V5 M18 16v-4',
  质量看板:'M4 3v17h17 M9 15v-5 M14 15V5 M19 15V8',
  定稿下载:'M12 3v12m-5-5 5 5 5-5 M4 16v4h16v-4',
  班级管理:'M2 9l10-5 10 5-10 5z M6 12v5q6 4 12 0v-5 M22 9v7',
  发布样例:'M3 12l18-9-6 18-4-7-8-2z M11 14 21 3',
  标注指南:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  成员权限:'M14 21v-2c0-6-12-6-12 0v2 M8 4a4 4 0 1 0 .1 0 M16 5q6 3 0 7 M17 15q5 0 5 6',
  折叠:'M3 4h18v16H3z M9 4v16 M16 9l-3 3 3 3',
  展开:'M3 4h18v16H3z M9 4v16 M13 9l3 3-3 3',
  搜索:'M10 3a7 7 0 1 0 .1 0 M15 15l6 6',
  返回:'M20 12H4m7-7-7 7 7 7',
  退出:'M10 4H4v16h6 M10 12h11m-5-5 5 5-5 5',
  进入:'M4 12h16m-7-7 7 7-7 7',
  项目:'M3 5h7l2 3h9v12H3z M3 11h18',
  关闭:'M6 6l12 12 M6 18 18 6',
  文字:'M3 19l6-15 6 15M5 14h8 M16 9h6m-3 0v10',
  帮助:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4 2.8q-1 .5-1 2.2 M12 17h.01',
  全屏:'M3 9V4h6 M15 4h6v5 M21 15v5h-6 M9 20H3v-5',
  设置:'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M12 2v3 M12 19v3 M4.9 4.9 7 7 M17 17l2.1 2.1 M2 12h3 M19 12h3 M4.9 19.1 7 17 M17 7l2.1-2.1',
  更多:'M5 12h.01 M12 12h.01 M19 12h.01',
  菜单:'M4 7h16 M4 12h16 M4 17h16',
  上传:'M12 16V4m-5 5 5-5 5 5 M4 17v3h16v-3',
  键盘:'M4 6h16v12H4z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10',
  勾选:'M5 12l4 4L19 6',
  常规:'M4 6h8 M16 6h4 M4 12h3 M11 12h9 M4 18h6 M14 18h6 M14 4v4 M9 10v4 M12 16v4',
  外观:'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.6-2.2-.5-1.4.5-2.8 2-2.8H18a3 3 0 0 0 3-3c0-5-4-10-9-10z M7.5 11h.01 M10 7.5h.01 M14.5 7.5h.01',
  编辑器:'M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z M13.5 6.5l3 3',
  重置:'M4 4v6h6 M4.5 15a8 8 0 1 0 1.7-8.3L4 10',
  用户:'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c0-5 4-7 8-7s8 2 8 7',
  文件:'M6 3h8l4 4v14H6z M14 3v4h4',
}

export function Icon({name,size=19}:{name:string;size?:number}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    <path d={strokes[name]} />
  </svg>
}

export function BrandMark({ size = 32, animated = false }: { size?: number; animated?: boolean }) {
  return <svg className={animated ? 'brand-mark is-animated' : 'brand-mark'} aria-hidden="true"
    width={size} height={size} viewBox="0 0 48 48" fill="none">
    <rect className="mark-frame" x="6.5" y="5.5" width="35" height="37" rx="10"/>
    <path className="mark-link" d="M17.2 33.4C19.6 27 21.4 21 24 16.4M24 16.4C26.6 21 28.4 27 30.8 33.4"/>
    <path className="mark-rule" d="M19.8 38.3H28.2"/>
    <circle className="mark-claim" cx="24" cy="15.4" r="3.4"/>
    <circle className="mark-node mark-node-a" cx="16.4" cy="34" r="3.1"/>
    <circle className="mark-node mark-node-b" cx="31.6" cy="34" r="3.1"/>
  </svg>
}

export function Brand({ compact = false, hero = false, animated = false }: { compact?: boolean; hero?: boolean; animated?: boolean }) {
  if (compact) return <div className="brand brand-compact" aria-label="法律论证教学与研究平台"><BrandMark size={30} animated={animated}/></div>
  return <div className={hero ? 'brand brand-hero' : 'brand'} aria-label="法律论证教学与研究平台">
    <BrandMark size={hero ? 64 : 32} animated={animated}/>
    <span className="brand-word">{hero ? <strong>法律论证教学与研究平台</strong> : <><strong>法律论证</strong><small>教学与研究</small></>}</span>
  </div>
}
