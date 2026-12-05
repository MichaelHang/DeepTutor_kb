import { beforeEach, expect, it } from 'vitest'
import { textFromDomSelection } from '@/lib/selection-text'

/** Read the selection the given range builder describes. */
function selectWith(build: (range: Range) => void): string {
  const selection = window.getSelection()!
  const range = document.createRange()
  build(range)
  selection.removeAllRanges()
  selection.addRange(range)
  return textFromDomSelection(selection)
}

/** Read the selection that covers what `pick` returns. */
function select(pick: (root: ParentNode) => Element): string {
  return selectWith((range) => range.selectNodeContents(pick(document)))
}

const MESSAGE = `
  <div data-chat-message-id="7">
    <p>下表列出两地气温：</p>
    <table>
      <thead>
        <tr><th>地区</th><th>气温</th><th>降水</th></tr>
      </thead>
      <tbody>
        <tr><td>甲地</td><td>20℃</td><td>800mm</td></tr>
        <tr><td>乙地</td><td>25℃</td><td>1200mm</td></tr>
      </tbody>
    </table>
    <p>数据来自题本。</p>
  </div>
`

beforeEach(() => {
  document.body.innerHTML = MESSAGE
})

it('reads a selected table back as a Markdown table', () => {
  const text = select((root) => root.querySelector('table')!)
  expect(text).toBe(
    [
      '| 地区 | 气温 | 降水 |',
      '| --- | --- | --- |',
      '| 甲地 | 20℃ | 800mm |',
      '| 乙地 | 25℃ | 1200mm |',
    ].join('\n'),
  )
})

it('keeps the words around a table on their own lines', () => {
  const text = selectWith((range) => {
    const paragraph = document.querySelector('p')!
    const lastCell = document.querySelectorAll('tbody tr')[1]!.lastElementChild!
      .firstChild!
    range.setStart(paragraph.firstChild!, 0)
    range.setEnd(lastCell, 4)
  })
  expect(text.startsWith('下表列出两地气温：')).toBe(true)
  expect(text).toContain('| 地区 | 气温 | 降水 |')
  expect(text).toContain('| 甲地 | 20℃ | 800mm |')
})

it('keeps only the rows the selection covers', () => {
  const text = select((root) => root.querySelectorAll('tbody tr')[1]!)
  expect(text).toBe(
    ['| | | |', '| --- | --- | --- |', '| 乙地 | 25℃ | 1200mm |'].join('\n'),
  )
})

it('keeps the inline Markdown of a cell', () => {
  document.body.innerHTML = `
    <div data-chat-message-id="8">
      <table>
        <thead><tr><th>项目</th><th>说明</th></tr></thead>
        <tbody><tr><td><strong>重点</strong></td><td>见 <code>page 3</code></td></tr></tbody>
      </table>
    </div>
  `
  const text = select((root) => root.querySelector('table')!)
  expect(text).toContain('| **重点** | 见 `page 3` |')
})

it('leaves a selection without a table as plain text', () => {
  const text = select((root) => root.querySelector('p')!)
  expect(text).toBe('下表列出两地气温：')
})

it('escapes a pipe inside a cell so the table keeps its columns', () => {
  document.body.innerHTML = `
    <div data-chat-message-id="9">
      <table>
        <thead><tr><th>名称</th><th>公式</th></tr></thead>
        <tbody><tr><td>甲</td><td>a | b</td></tr></tbody>
      </table>
    </div>
  `
  const text = select((root) => root.querySelector('table')!)
  expect(text).toContain('| 甲 | a \\| b |')
})
