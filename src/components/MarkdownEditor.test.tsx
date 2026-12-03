import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { MarkdownEditor } from './MarkdownEditor';
import { applyEncodedContent, decodeEmptyLines, encodeEmptyLines } from '../utils/emptyLines';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CommandPalette } from './CommandPalette';

// Mock tauri invoke
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

// Mock scrollIntoView for JSDOM
Element.prototype.scrollIntoView = vi.fn();

describe('CommandPalette', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders backdrop and dialog when open', async () => {
    mockInvoke.mockResolvedValue([]);
    const onOpenChange = vi.fn();

    render(<CommandPalette open={true} onOpenChange={onOpenChange} editor={null} currentFilename={null} />);

    // Check for backdrop
    const backdrop = document.querySelector('[class*="fixed"]');
    expect(backdrop).toBeInTheDocument();
  });

  it('renders search input with correct placeholder', async () => {
    mockInvoke.mockResolvedValue([]);
    render(<CommandPalette open={true} onOpenChange={vi.fn()} editor={null} currentFilename={null} />);

    await waitFor(() => {
      const input = screen.getByPlaceholderText('搜索笔记');
      expect(input).toBeInTheDocument();
    });
  });
});

describe('MarkdownEditor regressions with a real editor', () => {
  let editor: Editor;
  const onChange = vi.fn();
  beforeEach(() => {
    cleanup();
    onChange.mockClear();
    mockInvoke.mockResolvedValue([{ filename: 'Alpha.md', title: 'Alpha', content: '', modified: 1, kind: 'article', journal_date: null }]);
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  });

  async function mount(isFocusMode = false) {
    render(<MarkdownEditor theme="paper" onChange={onChange} onTyping={vi.fn()}
      onEditorReady={value => { editor = value; }} targetSearchText={null}
      onConsumedTargetSearchText={vi.fn()} isFocusMode={isFocusMode} knownTags={['alpha']} />);
    await waitFor(() => expect(editor).toBeDefined());
  }

  it('keeps previous paragraphs dim while typing and only reveals them during a drag', async () => {
    await mount(true);
    act(() => {
      editor.commands.setContent({
        type: 'doc',
        content: ['上一段', '当前段'].map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
      });
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    });
    const body = editor.view.dom;
    const mode = body.closest('.is-zen-mode')!;
    const previous = body.querySelector('p')!;
    expect(previous).not.toHaveClass('zen-active-block');
    fireEvent.mouseMove(body, { buttons: 0 });
    expect(mode).not.toHaveClass('is-zen-reveal');
    fireEvent.mouseMove(body, { buttons: 1 });
    expect(mode).toHaveClass('is-zen-reveal');
    fireEvent.compositionStart(body);
    expect(mode).not.toHaveClass('is-zen-reveal');
    fireEvent.mouseUp(window);
    act(() => { editor.commands.insertContent('继续写'); });
    fireEvent.mouseMove(body, { buttons: 0 });
    expect(mode).not.toHaveClass('is-zen-reveal');
    expect(previous).not.toHaveClass('zen-active-block');
  });

  it('saves angle-bracket text without rendering HTML', async () => {
    await mount();
    act(() => { editor.commands.insertContent({ type: 'text', text: 'before <script>alert(1)</script> <name> after' }); });
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('&lt;script&gt;'));
    act(() => editor.commands.setContent('```\n<name>\n```'));
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('<name>'));
    expect(editor.view.dom.querySelector('script')).toBeNull();
    expect(editor.getText()).toContain('<name>');
  });

  it('roundtrips imported structure and ordinary empty lines through the existing utility', async () => {
    await mount();
    const markdown = '# Heading\n\n> Quote\n\n```js\nconst x = 1;\n```\n\nText with `code` and ~~strike~~.\n\n---\n\n- item\n\nFirst\n\n\nSecond';
    act(() => applyEncodedContent(editor, encodeEmptyLines(markdown)));
    expect(editor.view.dom.querySelector('h1')?.textContent).toBe('Heading');
    expect(editor.view.dom.querySelector('blockquote')?.textContent).toBe('Quote');
    expect(editor.view.dom.querySelector('pre code')?.textContent).toContain('const x = 1;');
    const saved = decodeEmptyLines((editor.storage as unknown as { markdown: { getMarkdown(): string } }).markdown.getMarkdown());
    expect(saved).toContain('First\n\n\nSecond');
    const structure = editor.getJSON();
    act(() => applyEncodedContent(editor, encodeEmptyLines(saved)));
    expect(editor.getJSON()).toEqual(structure);
    expect(editor.options.enableInputRules).not.toContain('heading');
    act(() => editor.commands.setContent(''));
    act(() => editor.commands.insertContent({ type: 'text', text: '#' }));
    let handled = false;
    editor.view.someProp('handleTextInput', handler => {
      handled = handler(editor.view, 2, 2, ' ', () => editor.state.tr.insertText(' ')) === true;
      return handled;
    });
    expect(handled).toBe(false);
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph');
  });

  it('preserves consecutive empty lines inside fenced code', async () => {
    await mount();
    act(() => applyEncodedContent(editor, encodeEmptyLines('```\na\n\n\nb\n```')));
    expect(editor.state.doc.firstChild?.textContent).toBe('a\n\n\nb');
    const saved = decodeEmptyLines((editor.storage as any).markdown.getMarkdown());
    expect(saved).toContain('a\n\n\nb');
  });

  it('does not replace IME confirmation, refreshes suggestions after commit and closes on Escape', async () => {
    await mount();
    act(() => editor.commands.insertContent({ type: 'text', text: '#al' }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    const dom = editor.view.dom;
    expect(fireEvent.keyDown(dom, { key: 'Enter', isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(dom, { key: 'Enter', keyCode: 229 })).toBe(true);
    fireEvent.compositionStart(dom);
    act(() => editor.commands.insertContent({ type: 'text', text: 'p' }));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(fireEvent.keyDown(dom, { key: 'Enter' })).toBe(true);
    fireEvent.compositionEnd(dom);
    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument());
    expect(editor.getText()).toBe('#alp');
    fireEvent.keyDown(dom, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    act(() => { editor.commands.setContent(''); editor.commands.insertContent({ type: 'text', text: '#zzzzzz' }); });
    expect(screen.queryByRole('listbox')).toBeNull();
    act(() => { editor.commands.setContent(''); editor.commands.insertContent({ type: 'text', text: '[[zzzzzz' }); });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it('keeps a double-extension article link distinct from the shorter filename', async () => {
    mockInvoke.mockResolvedValue([
      { filename: '笔记.md', title: '普通文件', content: '# 普通文件', modified: 1 },
      { filename: '笔记.md.md', title: '双扩展名', content: '# 双扩展名', modified: 1 },
    ]);
    await mount();
    act(() => editor.commands.insertContent({ type: 'text', text: '[[' }));
    const suggestion = await screen.findByRole('option', { name: '双扩展名' });
    fireEvent.mouseDown(suggestion);
    expect(editor.getText()).toContain('[[笔记.md.md|双扩展名]]');
  });
});

describe('MarkdownEditor', () => {
  it('renders correctly', async () => {
    // Dynamic import so vi.mock('@tiptap/pm/state') is already installed
    const { MarkdownEditor } = await import('./MarkdownEditor');

    const onChange = vi.fn();
    const onTyping = vi.fn();
    render(
      <MarkdownEditor
        theme="paper"
        onChange={onChange}
        onTyping={onTyping}
        targetSearchText={null}
        onConsumedTargetSearchText={() => {}}
        isFocusMode={false}
        knownTags={[]}
      />
    );

    const editor = document.querySelector('.tiptap');
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveAttribute('contenteditable', 'true');
  });
});
