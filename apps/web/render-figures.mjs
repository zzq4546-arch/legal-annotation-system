import { build } from 'vite'
import { chromium } from 'playwright-core'
import { json } from 'node:stream/consumers'
import { once } from 'node:events'

// 不启动开发服务器，不从网络或请求中加载代码。标准输出每行返回一个单元的图片。
const input = await json(process.stdin)
const [bundle] = await build({
  configFile:false,logLevel:'silent',define:{'process.env.NODE_ENV':'"production"'},
  build:{write:false,lib:{entry:'src/renderFigures.tsx',formats:['iife'],name:'Figures'}},
})
const script = bundle.output.find(file => file.type==='chunk').code
const browser = await chromium.launch({channel:'chrome'})
try {
  const page = await browser.newPage({offline:true})
  await page.addScriptTag({content:script})
  const formats = input.format ? [input.format] : ['svg','png','jpg']
  const units = input.unit ? [input.unit] : input.graph.units.map(unit => unit.id)
  const data = await page.evaluateHandle(({graph,layout}) => ({graph,layout}),input)
  for (const unit of units) {
    const files = await page.evaluate(([source,key,types]) => window.Figures.render(source,key,types),[data,unit,formats])
    if (!process.stdout.write(JSON.stringify({unit,files})+'\n')) await once(process.stdout,'drain')
  }
} finally {
  await browser.close()
}
