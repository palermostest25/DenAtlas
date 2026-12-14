import base64
import http.client
import json
import os
import sys
import uuid
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


class ClientError(Exception):
    pass


def credentials():
    if sys.platform == 'darwin':
        from keyring.backends.macOS import Keyring
    elif sys.platform == 'win32':
        from keyring.backends.Windows import WinVaultKeyring as Keyring
    else:
        from keyring.backends.SecretService import Keyring
    return Keyring()


def origin(value):
    try:
        parsed = urlsplit(value)
        if (parsed.scheme == 'https' and parsed.hostname and parsed.username is None
                and parsed.path in ('', '/') and not parsed.query and not parsed.fragment
                and not any(char in value for char in '\\%?#')
                and all(32 < ord(char) < 127 for char in value) and parsed.port != 0):
            return 'https://' + parsed.netloc.lower()
    except ValueError:
        pass
    raise ClientError('Enter an HTTPS server origin without a path or credentials.')


class Atlas:
    def __init__(self, server, token, directory=Path.home() / '.denatlas'):
        self.server = origin(server)
        if not token or not token.isascii() or not token.isprintable() or ' ' in token:
            raise ClientError('Enter a valid API key.')
        self.token = token
        secret = HKDF(algorithm=hashes.SHA256(), length=32, salt=self.server.encode(),
                      info=b'DenAtlas desktop outbox v1').derive(token.encode())
        self.cipher = Fernet(base64.urlsafe_b64encode(secret))
        self.directory = directory / sha256(secret).hexdigest()

    def request(self, *, query=None, capture=None):
        connection = http.client.HTTPSConnection(urlsplit(self.server).netloc, timeout=12)
        headers = {'Authorization': 'Bearer ' + self.token, 'Accept': 'application/json'}
        path = '/api/atlas'
        try:
            if capture is None:
                connection.request('GET', path + '?' + urlencode({'q': query}), headers=headers)
            else:
                headers['Content-Type'] = 'application/json'
                connection.request('POST', path, json.dumps(capture).encode(), headers)
            response = connection.getresponse()
            if response.status in (401, 403):
                raise ClientError('Access denied. Check your API key.')
            if not 200 <= response.status < 300:
                raise ClientError(f'Server returned HTTP {response.status}.')
            data = json.loads(response.read(8_388_609))
            if isinstance(data, dict):
                if capture is not None:
                    if isinstance(data.get('receiptId'), str) and data['receiptId']:
                        return data['receiptId']
                elif isinstance(data.get('records'), list) and all(
                    isinstance(row, dict) and all(isinstance(row.get(field), str)
                    for field in ('id', 'title', 'text', 'source', 'createdAt'))
                    and isinstance(row.get('url'), (str, type(None))) for row in data['records']
                ):
                    return data['records']
        except (OSError, http.client.HTTPException) as error:
            raise ClientError('Connection failed. Check network and TLS.') from error
        except ValueError:
            pass
        finally:
            connection.close()
        raise ClientError('Incompatible Atlas response.')

    def enqueue(self, text):
        if not text.strip():
            raise ClientError('Enter a note or URL.')
        request_id = str(uuid.uuid4())
        payload = json.dumps({'requestId': request_id, 'text': text}).encode()
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        staging = self.directory / (request_id + '.tmp')
        with staging.open('xb') as stream:
            stream.write(self.cipher.encrypt(payload))
            stream.flush()
            os.fsync(stream.fileno())
        staging.replace(staging.with_suffix('.pending'))

    def pending(self):
        return sorted(self.directory.glob('*.pending'))

    def flush(self):
        receipts = []
        for path in self.pending():
            payload = json.loads(self.cipher.decrypt(path.read_bytes()))
            receipts.append(self.request(capture=payload))
            path.unlink(missing_ok=True)
        return receipts
