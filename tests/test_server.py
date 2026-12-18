import importlib.util
from pathlib import Path
import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

spec = importlib.util.spec_from_file_location("pb_server", Path(__file__).parents[1]/"server/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class Translator:
    def __init__(self, drop_markers=False):
        self.calls = 0
        self.drop_markers = drop_markers

    def raw(self, text):
        self.calls += 1
        return "日本語訳：" + (server.MARKER.sub("",text) if self.drop_markers else text)


class API(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.translator = Translator()
        self.app = server.App("test-model",Path(self.temp.name),self.translator)
        self.token = "test-key-which-is-not-a-real-secret"
        self.http = ThreadingHTTPServer(("127.0.0.1",0),server.handler_for(self.app,self.token))
        self.thread = threading.Thread(target=self.http.serve_forever,daemon=True)
        self.thread.start()

    def tearDown(self):
        self.http.shutdown(); self.http.server_close()
        self.app.pool.shutdown(); self.app.db.close(); self.temp.cleanup()

    def request(self,path,body=None,auth=True):
        headers={"Content-Type":"application/json"}
        if auth:headers['Authorization']='Bearer '+self.token
        request=urllib.request.Request(f'http://127.0.0.1:{self.http.server_port}'+path,data=None if body is None else json.dumps(body).encode(),headers=headers)
        with urllib.request.urlopen(request) as response:return json.load(response)

    def wait(self,result):
        for _ in range(100):
            if result['status']!='pending':return result
            time.sleep(.01);result=self.request('/jobs/'+result['job_id'])
        self.fail('job did not finish')

    def test_auth_required(self):
        with self.assertRaises(urllib.error.HTTPError) as caught:self.request('/health',auth=False)
        self.assertEqual(caught.exception.code,401)

    def test_translation_cache_and_no_raw_html(self):
        text='We optimize station locations while preserving ⟦PB0⟧ and ⟦PB1⟧.'
        result=self.wait(self.request('/translate',{'text':text}))
        self.assertEqual(result['status'],'done')
        self.assertIn('⟦PB0⟧',result['translation'])
        calls=self.translator.calls
        cached=self.request('/translate',{'text':text})
        self.assertTrue(cached['cached']);self.assertEqual(self.translator.calls,calls)

    def test_missing_math_falls_back_and_retains_every_marker(self):
        self.translator.drop_markers=True
        result=self.wait(self.request('/translate',{'text':'We estimate ⟦PB0⟧ under constraints ⟦PB1⟧.'}))
        self.assertEqual(server.MARKER.findall(result['translation']),['⟦PB0⟧','⟦PB1⟧'])

    def test_failed_generation_is_not_cached(self):
        def bad(text):raise RuntimeError('generation failed')
        self.translator.raw=bad
        result=self.wait(self.request('/translate',{'text':'This is an English paragraph.'}))
        self.assertEqual(result['status'],'error')
        self.assertEqual(self.app.db.execute('SELECT count(*) FROM cache').fetchone()[0],0)

    def test_limits(self):
        for text in ['', 'x'*16001]:
            with self.assertRaises(urllib.error.HTTPError) as caught:self.request('/translate',{'text':text})
            self.assertEqual(caught.exception.code,400)

    def test_exact_limit_does_not_add_an_empty_chunk(self):
        self.assertEqual(server.split_text('a'*1000), ['a'*1000])

    def test_model_change_invalidates_cache(self):
        with tempfile.TemporaryDirectory() as folder:
            model = Path(folder) / 'model'
            model.mkdir()
            keys = []
            for value in ['first', 'second']:
                (model / 'config.json').write_text(value)
                app = server.App(str(model), Path(folder), self.translator)
                keys.append(app.key('Example sentence.'))
                app.pool.shutdown()
                app.db.close()
            self.assertNotEqual(*keys)

    def test_chunking_does_not_lose_math(self):
        text=('A long sentence with ⟦PB0⟧ and many words. '*80)+'Conclusion.'
        chunks=server.split_text(text)
        self.assertTrue(all(len(c)<=1000 for c in chunks))
        self.assertEqual(server.MARKER.findall(' '.join(chunks)),server.MARKER.findall(text))


if __name__=='__main__':unittest.main()
