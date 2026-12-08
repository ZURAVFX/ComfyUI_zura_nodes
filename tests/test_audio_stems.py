import unittest
import audio_stems as stems
import torch


class AudioStemTests(unittest.TestCase):
    def test_overlap_reconstructs_across_chunk_boundaries(self):
        track = torch.arange(142, dtype=torch.float32).reshape(2, 71)
        for overlap in (1, 3, 8, 16):
            actual = stems.overlap_extract(track, lambda block: block * .5, overlap, chunk=16)
            torch.testing.assert_close(actual, track*.5)

    def test_separation_preserves_mono_sample_rate_length_and_mix(self):
        class Model:
            def to(self, device):
                return self
            def __call__(self, batch):
                return batch * .25
        x = torch.arange(523, dtype=torch.float32).reshape(1,1,-1)/523
        a,b = stems.separate({'waveform':x,'sample_rate':48000},Model(),'cpu')
        assert a['sample_rate'] == b['sample_rate'] == 48000
        assert a['waveform'].shape == b['waveform'].shape == x.shape
        torch.testing.assert_close(a['waveform']+b['waveform'],x)
