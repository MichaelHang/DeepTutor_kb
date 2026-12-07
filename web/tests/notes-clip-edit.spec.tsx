import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import NoteClipBlock from '@/features/notes/components/NoteClipBlock'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/common/MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => <div data-testid="rendered">{content}</div>,
}))
vi.mock('@/shared/ui/Tooltip', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

const TABLE = ['| 项目 | 甲地 |', '| --- | --- |', '| 气温 | 18℃ |'].join('\n')

function renderClip(onSave = vi.fn()) {
  render(
    <NoteClipBlock
      title="项目 · 甲地"
      markdown={TABLE}
      sourceUrl="/chat/session-1"
      onSave={onSave}
    />,
  )
  return onSave
}

it('shows the clipped passage and where it came from', async () => {
  renderClip()
  expect(await screen.findByTestId('rendered')).toHaveTextContent('项目')
  expect(screen.getByRole('link', { name: 'Return to source' })).toHaveAttribute(
    'href',
    '/chat/session-1',
  )
})

it('opens the passage for editing and keeps the source link', () => {
  renderClip()
  fireEvent.click(screen.getByRole('button', { name: 'Edit text' }))
  expect(screen.getByRole('textbox', { name: 'Excerpt' })).toHaveValue(TABLE)
  expect(screen.getByRole('link', { name: 'Return to source' })).toBeInTheDocument()
})

it('saves the edited passage and goes back to reading it', async () => {
  const onSave = renderClip()
  fireEvent.click(screen.getByRole('button', { name: 'Edit text' }))
  const box = screen.getByRole('textbox', { name: 'Excerpt' })
  fireEvent.change(box, { target: { value: '改成自己的文字' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ markdown: '改成自己的文字' }))
  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'Excerpt' })).not.toBeInTheDocument(),
  )
})

it('saves on the keyboard and cancels without saving', async () => {
  const onSave = renderClip()
  fireEvent.click(screen.getByRole('button', { name: 'Edit text' }))
  const box = screen.getByRole('textbox', { name: 'Excerpt' })
  fireEvent.change(box, { target: { value: '按回车保存' } })
  fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ markdown: '按回车保存' }))

  fireEvent.click(screen.getByRole('button', { name: 'Edit text' }))
  const again = screen.getByRole('textbox', { name: 'Excerpt' })
  fireEvent.change(again, { target: { value: '按 esc 放弃' } })
  fireEvent.keyDown(again, { key: 'Escape' })
  expect(onSave).toHaveBeenCalledTimes(1)
  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'Excerpt' })).not.toBeInTheDocument(),
  )
})

it('renames the label that says where the passage came from', async () => {
  const onSave = renderClip()
  fireEvent.click(screen.getByRole('button', { name: 'Title' }))
  const input = screen.getByRole('textbox', { name: 'Title' })
  expect(input).toHaveValue('项目 · 甲地')
  fireEvent.change(input, { target: { value: '热力环流数据' } })
  fireEvent.keyDown(input, { key: 'Enter' })

  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ title: '热力环流数据' }))
  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'Title' })).not.toBeInTheDocument(),
  )
})

it('saves a renamed label once, even when the field loses focus after saving', async () => {
  const onSave = renderClip()
  fireEvent.click(screen.getByRole('button', { name: 'Title' }))
  const input = screen.getByRole('textbox', { name: 'Title' })
  fireEvent.change(input, { target: { value: '只存一次' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ title: '只存一次' }))

  fireEvent.blur(input)
  expect(onSave).toHaveBeenCalledTimes(1)
})

it('cancels a rename without saving it', async () => {
  const onSave = renderClip()
  fireEvent.click(screen.getByRole('button', { name: 'Title' }))
  const input = screen.getByRole('textbox', { name: 'Title' })
  fireEvent.change(input, { target: { value: '放弃这个名字' } })
  fireEvent.keyDown(input, { key: 'Escape' })

  await waitFor(() =>
    expect(screen.queryByRole('textbox', { name: 'Title' })).not.toBeInTheDocument(),
  )
  expect(onSave).not.toHaveBeenCalled()
})

it('keeps the source link while the label is being renamed', () => {
  renderClip()
  fireEvent.click(screen.getByRole('button', { name: 'Title' }))
  expect(screen.getByRole('textbox', { name: 'Title' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Return to source' })).toBeInTheDocument()
})
