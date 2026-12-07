import { expect, it } from 'vitest'
import { clipLabel } from '@/features/notes/model/note-clips'

const TABLE = ['| 地区 | 气温 | 降水 |', '| --- | --- | --- |', '| 甲地 | 20℃ | 800mm |'].join(
  '\n',
)

it('names a table by its header row', () => {
  expect(clipLabel(TABLE)).toBe('地区 · 气温 · 降水')
})

it('drops the opener an answer starts with', () => {
  expect(clipLabel('好的，下面我们来看热力环流的形成机制。')).toBe(
    '下面我们来看热力环流的形成机制',
  )
  expect(clipLabel('当然没问题！')).toBe('')
  expect(clipLabel('以下是热力环流的三个成因')).toBe('热力环流的三个成因')
})

it('drops an opener that only reads as one after a comma', () => {
  expect(clipLabel('首先，热力环流的本质是密度的差异')).toBe('热力环流的本质是密度的差异')
  expect(clipLabel('下面，热力环流的成因有三个')).toBe('热力环流的成因有三个')
  // Without the comma, 下面 is part of the sentence and stays.
  expect(clipLabel('下面的面积公式是 S = ab')).toBe('下面的面积公式是 S = ab')
})

it('drops an opener written in English', () => {
  expect(clipLabel('Sure, the warm air rises first.')).toBe('the warm air rises first.')
})

it('drops the punctuation a mid-sentence selection carries', () => {
  expect(clipLabel('，从而形成环流。')).toBe('从而形成环流')
  expect(clipLabel('  热力环流：  ')).toBe('热力环流')
})

it('keeps a plain first line as it is', () => {
  expect(clipLabel('热力环流的形成机制')).toBe('热力环流的形成机制')
})

it('cuts a long label and says so', () => {
  const label = clipLabel('热'.repeat(80))
  expect(label).toHaveLength(49)
  expect(label.endsWith('…')).toBe(true)
})
