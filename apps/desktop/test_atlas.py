import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

from atlas import Atlas, ClientError, origin


class AtlasTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.client = Atlas('https://example.test', 'fixture', self.directory)

    def test_origin(self):
        self.assertEqual(origin('https://EXAMPLE.test:8443/'), 'https://example.test:8443')
        for address in ['http://host', 'https://user@host', 'https://host/path',
                        'https://host?query', 'https://host\\other', 'https://host:99999']:
            with self.assertRaises(ClientError):
                origin(address)

    @patch('atlas.http.client.HTTPSConnection')
    def test_retry(self, connection):
        self.client.enqueue('private fixture')
        self.assertNotIn(b'private fixture', self.client.pending()[0].read_bytes())
        self.assertFalse(Atlas(self.client.server, 'other', self.directory).pending())
        self.assertFalse(Atlas('https://other.test', 'fixture', self.directory).pending())
        transport = connection.return_value
        response = transport.getresponse.return_value
        response.status = 200
        response.read.side_effect = [TimeoutError(), b'{}', b'{"receiptId":"saved"}']
        for _ in range(2):
            with self.assertRaises(ClientError):
                self.client.flush()
        restarted = Atlas(self.client.server, 'fixture', self.directory)
        self.assertEqual(restarted.flush(), ['saved'])
        self.assertFalse(restarted.pending())
        bodies = [json.loads(call.args[2]) for call in transport.request.call_args_list]
        self.assertEqual(bodies, [bodies[0]] * 3)
        self.assertEqual(UUID(bodies[0]['requestId']).version, 4)
        self.assertEqual(bodies[0]['text'], 'private fixture')

    @patch('atlas.http.client.HTTPSConnection')
    def test_recall(self, connection):
        transport = connection.return_value
        response = transport.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"records":[]}'
        self.assertEqual(self.client.request(query='a & b'), [])
        transport.request.assert_called_once_with('GET', '/api/atlas?q=a+%26+b', headers={
            'Authorization': 'Bearer fixture', 'Accept': 'application/json'})
        for status in [302, 401, 403, 500]:
            response.status = status
            with self.assertRaises(ClientError):
                self.client.request(query='')
        self.assertEqual(transport.request.call_count, 5)
