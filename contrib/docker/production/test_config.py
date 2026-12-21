"""Release invariants; run with python3 -m unittest discover -s contrib/docker/production."""
import json
from pathlib import Path
import unittest
import yaml

ROOT = Path(__file__).resolve().parents[3]

class ProductionConfig(unittest.TestCase):
    def setUp(self):
        self.config = yaml.safe_load((ROOT / 'contrib/docker/docker-compose.prod.yaml').read_text())
        self.services = self.config['services']

    def test_exposure_and_routing(self):
        ports = {port for service in self.services.values() for port in service.get('ports', [])}
        self.assertEqual(ports, {'80:80', '443:443', '10000:10000/udp'})
        for name, service in self.services.items():
            for label in service.get('labels', []):
                if '.tls.certresolver=' in label:
                    self.assertTrue(label.endswith('=myresolver'), name)
            if service.get('labels'):
                self.assertIn('internal', service['networks'])
                self.assertTrue(any(x.startswith('traefik.docker.network=') for x in service['labels']))
        self.assertNotIn('--api.insecure=true', self.services['reverse-proxy']['command'])
        labels = self.services['play']['labels']
        self.assertIn('traefik.http.routers.play-ws.priority=100', labels)
        self.assertIn('traefik.http.routers.play-campus-api.middlewares=auth-guard@docker', labels)
        self.assertEqual(self.services['play']['environment']['GATEWAY_AUTH_ENABLED'], 'true')

    def test_private_meetings(self):
        portal = self.services['meet-portal']
        self.assertIn('SECRET_JITSI_KEY', portal['environment'])
        self.assertIn('meet-admin-data:/data', portal['volumes'])
        self.assertIn('traefik.http.routers.meet-portal.rule=Host(`meet.1122.academy`) && (Path(`/`) || PathPrefix(`/_meet/`))', portal['labels'])
        for name in ['play', 'back']:
            self.assertEqual(self.services[name]['environment']['JITSI_PRIVATE_MODE'], 'true')
            self.assertIn('SECRET_JITSI_KEY', self.services[name]['environment'])
        env = self.services['prosody']['environment']
        self.assertEqual(env['JWT_ALLOW_EMPTY'], '0')
        self.assertEqual(env['ENABLE_GUESTS'], '0')
        self.assertIn('token_affiliation', env['XMPP_MUC_MODULES'])
        self.assertIn('meet_portal', env['XMPP_MUC_MODULES'])
        self.assertEqual(self.services['prosody']['build']['context'], './production/prosody')
        self.assertEqual(self.services['jicofo']['environment']['ENABLE_AUTO_OWNER'], '0')
        self.assertEqual(self.services['jicofo']['environment']['JICOFO_ENABLE_AUTH'], '0')
        self.assertEqual(self.services['jitsi-web']['environment']['ENABLE_P2P'], '0')
        self.assertEqual(self.services['play']['environment']['VC_ANALYTICS_REQUIRED'], 'true')

    def test_map_has_assets_spawn_and_private_meeting(self):
        path = ROOT / 'maps/1122-maps/my-map/map-1122-campus.json'
        data = json.loads(path.read_text())
        for layer in data['layers']:
            if layer['type'] == 'tilelayer':
                self.assertEqual(len(layer['data']), data['width'] * data['height'], layer['name'])
        floor = next(layer for layer in data['layers'] if layer['name'] == 'floor')
        self.assertGreater(sum(bool(tile) for tile in floor['data']), len(floor['data']) // 2)
        for tileset in data['tilesets']:
            if 'image' in tileset:
                self.assertTrue((path.parent / tileset['image']).is_file(), tileset['image'])
        start = next(layer for layer in data['layers'] if layer['name'] == 'start')
        collisions = next(layer for layer in data['layers'] if layer['name'] == 'collisions')
        self.assertTrue(any(start['data']))
        self.assertTrue(all(not collisions['data'][i] for i, tile in enumerate(start['data']) if tile))
        rooms = [layer for layer in data['layers']
                 if any(p['name'] == 'jitsiRoom' for p in layer.get('properties', []))]
        self.assertTrue(rooms)
        for room in rooms:
            self.assertIn({'name': 'jitsiRoomAdminTag', 'type': 'string', 'value': 'admin'}, room['properties'])
        for prop in data.get('properties', []):
            if prop['name'] in ['script', 'mapImage']:
                self.assertTrue((path.parent / prop['value']).is_file())

if __name__ == '__main__':
    unittest.main()
