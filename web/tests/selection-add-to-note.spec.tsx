import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import SelectionActions from '@/features/chat/components/SelectionActions'

const mock = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  request: vi.fn(),
  notify: vi.fn(),
  changed: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  apiUrl: (url: string) => url,
  apiFetch: vi.fn(),
}))
vi.mock('@/lib/notifications', () => ({ notify: mock.notify }))
vi.mock('@/lib/co-writer-events', () => ({ notifyCoWriterChanged: mock.changed }))
vi.mock('@/hooks/useVoiceAutoplay', () => ({
  useVoiceAutoplay: () => ({ autoplayEnabled: false }),
}))
vi.mock('@/components/chat/home/ResponderList', () => ({ default: () => null }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (s: string) => s }) }))
vi.mock('@/lib/notes-api', () => ({
  listNotes: mock.list,
  createNote: mock.create,
  getNote: mock.get,
  saveNote: mock.save,
  noteRequest: mock.request,
}))

function renderToolbar(props: { text?: string } = {}) {
  return render(
    <SelectionActions
      text={props.text ?? '热力环流是空气受热不均形成的环流。'}
      anchor={{ left: 40, right: 140, top: 180, bottom: 200 }}
      agents={[]}
      sourceUrl="/chat/session-1"
      sourceId="42"
      onAsk={vi.fn()}
      onAddToChat={vi.fn()}
      onDismiss={vi.fn()}
    />
  )
}

beforeEach(() => {
  mock.list.mockReset()
  mock.create.mockReset()
  mock.get.mockReset()
  mock.save.mockReset()
  mock.request.mockReset()
  mock.notify.mockReset()
  mock.changed.mockReset()
  mock.list.mockResolvedValue({ documents: [{ id: 'page-1', title: '地理笔记' }] })
  mock.get.mockResolvedValue({ id: 'page-1', blocks: [], content: '', revision: 3 })
  mock.request.mockResolvedValue({})
})

it('offers a notebook action beside the chat and ask actions', async () => {
  renderToolbar()
  const button = screen.getByRole('button', { name: 'Add to a note' })
  expect(button).toBeInTheDocument()
  fireEvent.click(button)
  expect(await screen.findByRole('menuitem', { name: '地理笔记' })).toBeInTheDocument()
})

it('files the selection as a clip on the chosen page', async () => {
  renderToolbar()
  fireEvent.click(screen.getByRole('button', { name: 'Add to a note' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '地理笔记' }))

  await waitFor(() =>
    expect(mock.request).toHaveBeenCalledWith(
      '/page-1/clips',
      expect.objectContaining({
        markdown: '热力环流是空气受热不均形成的环流。',
        // The title is a caption: the passage's own first line, trimmed.
        title: '热力环流是空气受热不均形成的环流',
        source_url: '/chat/session-1',
        source_id: '42',
      })
    )
  )
  expect(mock.notify).toHaveBeenCalledWith('Added to note', { tone: 'success' })
  expect(await screen.findByRole('link', { name: 'Open note' })).toHaveAttribute(
    'href',
    '/co-writer/page-1'
  )
})

it('creates a page for the selection when the learner picks a new one', async () => {
  mock.create.mockResolvedValue({ id: 'page-new', title: 'x', content: '' })
  renderToolbar()
  fireEvent.click(screen.getByRole('button', { name: 'Add to a note' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'New page' }))

  await waitFor(() => expect(mock.create).toHaveBeenCalled())
  await waitFor(() =>
    expect(mock.request).toHaveBeenCalledWith(
      '/page-new/clips',
      expect.objectContaining({ markdown: '热力环流是空气受热不均形成的环流。' })
    )
  )
})

it('reports a failed save instead of claiming the passage was filed', async () => {
  mock.request.mockRejectedValue(new Error('notebook is offline'))
  renderToolbar()
  fireEvent.click(screen.getByRole('button', { name: 'Add to a note' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '地理笔记' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('notebook is offline')
  expect(mock.notify).not.toHaveBeenCalled()
  expect(screen.queryByRole('link', { name: 'Open note' })).not.toBeInTheDocument()
})

it('re-reads the pages each time the menu opens, so a new page is a target', async () => {
  mock.list
    .mockResolvedValueOnce({ documents: [] })
    .mockResolvedValueOnce({ documents: [{ id: 'page-1', title: '地理笔记' }] })
  renderToolbar()
  const button = screen.getByRole('button', { name: 'Add to a note' })

  fireEvent.click(button)
  expect(await screen.findByText('Your notebook is empty')).toBeInTheDocument()

  fireEvent.click(button)
  fireEvent.click(button)
  expect(await screen.findByRole('menuitem', { name: '地理笔记' })).toBeInTheDocument()
  expect(mock.list).toHaveBeenCalledTimes(2)
})

it('drops the receipt of the last passage when a new one is selected', async () => {
  const { rerender } = renderToolbar()
  fireEvent.click(screen.getByRole('button', { name: 'Add to a note' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '地理笔记' }))
  expect(await screen.findByRole('link', { name: 'Open note' })).toBeInTheDocument()

  rerender(
    <SelectionActions
      text="另一段被选中的文字。"
      anchor={{ left: 40, right: 140, top: 180, bottom: 200 }}
      agents={[]}
      sourceUrl="/chat/session-1"
      sourceId="43"
      onAsk={vi.fn()}
      onAddToChat={vi.fn()}
      onDismiss={vi.fn()}
    />
  )

  expect(screen.queryByRole('link', { name: 'Open note' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Add to a note' }))
  expect(await screen.findByRole('menuitem', { name: '地理笔记' })).toBeInTheDocument()
})
