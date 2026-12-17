import hashlib, importlib.util, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
spec=importlib.util.spec_from_file_location("model_downloads",root/"artist_studio/model_downloads.py")
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
class ReceiptTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.file=self.root/m._H3_VAE_NAME
        self.roots=[self.root]
        self.pins={(len(v),hashlib.sha256(v).hexdigest()):p for v,p in zip((b"stock",b"experimental"),m._H3_DIRECTOR_PINS.values())}
    def get(self,names=()):
        with patch.object(m,'_H3_DIRECTOR_PINS',self.pins):
            return m.inspect("h3_first_last",{f['folder']:self.roots for f in m.CATALOG['h3_first_last']['files']},{"vae":names})['files'][2]
    def test_pins(self):
        recipe=m.CATALOG['h3_int8_vae']['files'][0]
        self.assertIn((recipe["size_bytes"],recipe["sha256"]),m._H3_DIRECTOR_PINS)
        self.assertEqual("Kijai/MiniMax-H3-experimental",m._H3_DIRECTOR_PINS[3171670912,"9bb2d96f218c76babd85e0611b85ca8fb330a90546c01a0005e8a58a59593410"][0])
        self.assertFalse(self.get()['incomplete'])
        for data in (b'stock',b'experimental'):
            self.file.write_bytes(data)
            result=self.get()
            self.assertTrue(result['installed'])
            self.assertEqual(hashlib.sha256(data).hexdigest(),result["director_vae"]["sha256"])
            self.assertEqual(recipe["sha256"],result["sha256"])
            self.assertFalse(m.inspect('h3_int8_vae',{'vae':self.roots})['files'][0]['installed'])
            self.file.write_bytes(b'x'*len(data))
            self.assertTrue(self.get()['incomplete'])
            self.assertFalse(self.get()['installed'])
    def test_shadow(self):
        self.file.write_bytes(b"stock")
        self.roots.append(self.root)
        self.assertTrue(self.get()['installed'])
        second=self.root/'other'
        second.mkdir()
        (second/self.file.name).write_bytes(b"experimental")
        self.roots.append(second)
        self.assertFalse(self.get()['installed'])
    def test_nested(self):
        (self.root/'nested').mkdir()
        (self.root/'nested'/self.file.name).write_bytes(b"stock")
        n='nested/'+self.file.name
        self.assertEqual(n,self.get([n])['director_vae']['loader_name'])
        (self.root/'other').mkdir()
        (self.root/'other'/self.file.name).write_bytes(b"stock")
        self.assertFalse(self.get([n,'other/'+self.file.name])['installed'])
if __name__=='__main__':unittest.main()
