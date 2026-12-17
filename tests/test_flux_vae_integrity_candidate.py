import sys, tempfile, hashlib, unittest
from pathlib import Path
from unittest.mock import patch
import importlib.util
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
spec=importlib.util.spec_from_file_location('zura_candidate_model_downloads',root/'artist_studio/model_downloads.py')
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class FluxVariantTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name)/"flux2-vae.safetensors"
        self.layout={(len(data),hashlib.sha256(data).hexdigest()) for data in (b"small",b"alternative")}
        self.recipe=dict(name="tiny",note="",license_url="",gated=False,files=[dict(
            filename=self.path.name,folder="vae",size_bytes=5,sha256=hashlib.sha256(b"small").hexdigest())])
        self.loc={"vae":[self.path.parent]}
        m._hash_flux_vae.cache_clear()
    def inspect(self):
        with patch.dict(m.CATALOG,{"tiny":self.recipe}),patch.object(m,"_FLUX_VAE_LAYOUTS",self.layout):
            return m.inspect("tiny",self.loc)
    def test_optional(self):
        self.assertEqual(5,self.inspect()["remaining_bytes"])
        self.path.write_bytes(b"alternative")
        self.assertEqual(0,self.inspect()["remaining_bytes"])
        self.assertEqual(5,self.inspect()["files"][0]["size_bytes"])
        self.assertEqual(0,self.inspect()["remaining_bytes"])
        self.assertEqual(2,m._hash_flux_vae.cache_info().hits)
        self.assertEqual(b"alternative", self.path.read_bytes())
    def test_same_size_corruption(self):
        for data in (b"small",b"alternative"):
            self.path.write_bytes(data)
            self.assertEqual(0,self.inspect()["remaining_bytes"])
            self.path.write_bytes(b"x"*len(data))
            changed=self.path.stat().st_mtime+1
            import os
            os.utime(self.path,(changed,changed))
            self.assertTrue(self.inspect()["files"][0]["incomplete"])
    def test_conflicting_roots(self):
        self.path.write_bytes(b"alternative")
        other=self.path.parent/"second"
        other.mkdir()
        (other/self.path.name).write_bytes(b"bad")
        self.loc["vae"].append(other)
        self.assertTrue(self.inspect()["files"][0]["incomplete"])
    def test_no_false_alias(self):
        self.path.write_bytes(b"alternative")
        self.recipe["files"][0]["sha256"]="0"*64
        self.assertTrue(self.inspect()["files"][0]["incomplete"])
    def test_release_pins(self):
        self.assertEqual(m._FLUX_VAE_LAYOUTS,{
            (336211292,"868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3"),
            (336213556,"d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5")})

if __name__=="__main__":
    unittest.main()