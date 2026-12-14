import json
import sys
import tkinter as tk
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from tkinter import filedialog, messagebox, ttk
from tkinter.scrolledtext import ScrolledText
from urllib.parse import urlsplit

from atlas import Atlas, ClientError, credentials

ACCOUNT = ('DenAtlas Desktop', 'active')


class Desktop:
    def __init__(self, root):
        self.root = root
        self.busy = False
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.client = None
        root.title('DenAtlas')
        root.minsize(580, 520)
        self.status = tk.StringVar(value='Connect with your server and API key.')
        ttk.Label(root, textvariable=self.status, padding=12).pack(side='bottom', fill='x')
        self.body = ttk.Frame(root, padding=16)
        self.body.pack(fill='both', expand=True)
        self.login()
        try:
            saved = credentials().get_password(*ACCOUNT)
            if saved:
                self.workspace(Atlas(*json.loads(saved)))
        except Exception:
            self.status.set('Unlock your OS credential store to restore your account.')

    def reset(self, title):
        for child in self.body.winfo_children():
            child.destroy()
        ttk.Label(self.body, text=title, font=('TkDefaultFont', 17, 'bold')).pack(anchor='w', pady=10)

    def run(self, work, done):
        if self.busy:
            return
        self.busy = True
        self.status.set('Connecting…')
        future = self.pool.submit(work)

        def poll():
            if not future.done():
                self.root.after(60, poll)
                return
            self.busy = False
            try:
                done(future.result())
            except ClientError as error:
                self.status.set(str(error))
            except Exception:
                self.status.set('Operation failed. Check local storage and OS keyring.')
            if self.client and self.client.pending():
                self.status.set(f'{len(self.client.pending())} pending · {self.status.get()}')
        poll()

    def login(self):
        self.reset('Connect to DenAtlas')
        server = ttk.Entry(self.body)
        token = ttk.Entry(self.body, show='•')
        for label, entry in [('Server (https://…)', server), ('API key', token)]:
            ttk.Label(self.body, text=label).pack(anchor='w', pady=6)
            entry.pack(fill='x')

        def connect():
            address, key = server.get().strip(), token.get().strip()

            def verify():
                client = Atlas(address, key)
                client.request(query='')
                credentials().set_password(*ACCOUNT, json.dumps([client.server, key]))
                return client
            self.run(verify, self.workspace)
        ttk.Button(self.body, text='Connect', command=connect).pack(anchor='e', pady=12)
        token.bind('<Return>', lambda event: connect())
        server.focus_set()

    def workspace(self, client):
        self.client = client
        self.reset('DenAtlas')
        modifier = 'Command' if sys.platform == 'darwin' else 'Control'
        menu = tk.Menu(self.root)
        actions = tk.Menu(menu, tearoff=False)
        menu.add_cascade(label='DenAtlas', menu=actions)
        self.root.configure(menu=menu)
        self.note = ScrolledText(self.body, height=5, wrap='word')
        self.note.pack(fill='x')
        toolbar = ttk.Frame(self.body)
        toolbar.pack(fill='x', pady=8)
        for label, command in [('Save capture', self.save), ('Import text…', self.import_text),
                               ('Retry pending', self.retry)]:
            ttk.Button(toolbar, text=label, command=command).pack(side='left', padx=2)
        self.query = ttk.Entry(self.body)
        self.query.pack(fill='x', pady=5)
        self.query.bind('<Return>', lambda event: self.search())
        ttk.Button(self.body, text='Search', command=self.search).pack(anchor='w')
        self.results = ttk.Treeview(self.body, columns=('source', 'date'), height=5)
        for field, label, width in [('#0', 'Title', 300), ('source', 'Source', 130), ('date', 'Saved', 105)]:
            self.results.heading(field, text=label)
            self.results.column(field, width=width)
        self.results.pack(fill='both', expand=True, pady=8)
        self.results.bind('<<TreeviewSelect>>', self.detail)
        self.preview = ScrolledText(self.body, height=6, wrap='word', state='disabled')
        self.preview.pack(fill='both', expand=True)
        self.link = ttk.Button(self.body, text='Open source', state='disabled')
        self.link.pack(anchor='e', pady=4)
        for name, key, action in [('Quick capture', 'n', self.show), ('Find', 'f', self.query.focus_set),
                                  ('Save', 'Return', self.save)]:
            actions.add_command(label=name, accelerator=f'{modifier}+{key}', command=action)
            self.root.bind(f'<{modifier}-{key}>', lambda event, callback=action: callback() or 'break')
        actions.add_command(label='Sign out', command=self.logout)
        actions.add_command(label='Quit', command=self.root.destroy)
        self.status.set(f'{client.server} · {len(client.pending())} pending')
        self.note.focus_set()

    def logout(self):
        if self.busy:
            return
        if self.client.pending() and not messagebox.askyesno(
            'Pending captures', 'You will need this exact API key to recover pending notes. Sign out?'
        ):
            return
        try:
            credentials().delete_password(*ACCOUNT)
        except Exception:
            self.status.set('Could not remove credentials. Unlock the keyring.')
            return
        self.root.destroy()

    def show(self):
        self.root.deiconify()
        self.root.lift()
        if self.client:
            self.note.focus_set()

    def import_text(self):
        path = filedialog.askopenfilename(filetypes=[('Plain text', '*.txt *.md')])
        if path:
            try:
                with open(path, encoding='utf-8') as stream:
                    text = stream.read(100001)
                if len(text) > 100000:
                    raise ValueError
                self.note.insert('insert', text)
            except (OSError, ValueError):
                self.status.set('Choose a readable UTF-8 file up to 100,000 characters.')

    def save(self):
        if self.busy:
            self.status.set('Busy. Retry when the current request finishes.')
            return
        try:
            self.client.enqueue(self.note.get('1.0', 'end-1c'))
        except (OSError, ClientError):
            self.status.set('Not queued. Check note and disk space.')
            return
        self.note.delete('1.0', 'end')
        self.retry()

    def retry(self):
        self.run(self.client.flush, lambda receipts: self.status.set(f'{len(receipts)} captures synced.'))

    def search(self):
        query = self.query.get()

        def display(rows):
            self.rows = rows
            self.results.delete(*self.results.get_children())
            self.detail()
            for index, row in enumerate(rows):
                self.results.insert('', 'end', iid=str(index), text=row['title'],
                                    values=(row['source'], row['createdAt'][:10]))
            if rows:
                self.results.selection_set('0')
            self.status.set(f'{len(rows)} results' if rows else 'No results. Try a different phrase.')
        self.run(lambda: self.client.request(query=query), display)

    def detail(self, event=None):
        selected = self.results.selection()
        row = self.rows[int(selected[0])] if selected else {}
        url = row.get('url') or ''
        self.preview.configure(state='normal')
        self.preview.delete('1.0', 'end')
        self.preview.insert('end', (url + '\n' if url else '') + row.get('text', ''))
        self.preview.configure(state='disabled')
        self.link.configure(state='disabled')
        try:
            parsed = urlsplit(url)
            if parsed.scheme in ('http', 'https') and parsed.hostname and parsed.username is None:
                self.link.configure(state='normal', command=lambda: webbrowser.open(url))
        except ValueError:
            pass

    def tray(self):
        import pystray
        from PIL import Image, ImageDraw

        image = Image.new('RGBA', (64, 64))
        draw = ImageDraw.Draw(image)
        draw.ellipse((2, 2, 62, 62), fill='#175b59')
        draw.polygon([(45, 10), (37, 37), (19, 54), (27, 27)], fill='white')
        entries = pystray.Menu(
            pystray.MenuItem('Quick capture', lambda: self.root.after(0, self.show), default=True),
            pystray.MenuItem('Quit', lambda: self.root.after(0, self.root.destroy)))
        icon = pystray.Icon('DenAtlas', image, 'DenAtlas', entries)
        icon.run_detached()
        return icon


if __name__ == '__main__':
    window = tk.Tk()
    app = Desktop(window)
    try:
        tray = app.tray()
    except Exception:
        tray = None
    window.mainloop()
    if tray:
        tray.stop()
