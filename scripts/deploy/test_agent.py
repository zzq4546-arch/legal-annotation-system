import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import agent

class DeploymentSafety(unittest.TestCase):
    def fixture(self):
        sha = 'a'*40
        workflow = dict(id=2, run_attempt=1, head_sha=sha, head_branch='main', event='workflow_run', path='.github/workflows/deploy.yml', repository={'full_name':agent.REPO})
        ci = dict(id=1, head_sha=sha, head_branch='main', event='push', path='.github/workflows/ci.yml', repository={'full_name':agent.REPO}, conclusion='success')
        meta = dict(format=1, repository=agent.REPO, commit=sha, platform='linux', arch='x64', node_major=24, java_major=25, run_id=2, run_attempt=1, ci_run_id=1)
        return meta,sha,workflow,ci,[dict(name='Publish tested main', conclusion='success')]
    def test_health_and_github_use_separate_accept_headers(self):
        with patch.object(agent.urllib.request, 'urlopen') as opened:
            opened.return_value.__enter__.return_value.read.return_value = b'{}'
            for url, expected in [(agent.BASE+'/actuator/health/readiness','application/json'), (agent.API+'/actions/runs','application/vnd.github+json')]:
                agent.request(url)
                self.assertEqual(opened.call_args.args[0].get_header('Accept'), expected)

    def test_accept_successful_main(self):
        agent.validate(*self.fixture())
    def test_reject_failed_or_pr_or_foreign(self):
        for key,value in [('conclusion','failure'),('event','pull_request'),('head_branch','other'),('head_sha','b'*40),('repository',{'full_name':'other/repo'})]:
            items=list(self.fixture());items[3][key]=value
            with self.assertRaises(ValueError): agent.validate(*items)
    def test_reject_unpublished_or_wrong_attempt(self):
        items=list(self.fixture());items[4]=[]
        with self.assertRaises(ValueError): agent.validate(*items)
        items=list(self.fixture());items[0]['run_attempt']=2
        with self.assertRaises(ValueError): agent.validate(*items)
    def test_archive_rejects_traversal_and_external_symlinks(self):
        for name,link in [('../escape',None),('apps/escape','/etc/passwd')]:
            with tempfile.TemporaryDirectory() as tmp:
                p=Path(tmp);bundle=p/'x.tar'
                with tarfile.open(bundle,'w') as archive:
                    info=tarfile.TarInfo(name)
                    if link: info.type=tarfile.SYMTYPE;info.linkname=link
                    archive.addfile(info)
                with self.assertRaises((ValueError,tarfile.FilterError)): agent.extract(bundle,p/'stage')
                self.assertFalse((p/'escape').exists())
    def test_status_has_only_public_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/'public').mkdir()
            with patch.object(agent,'STATE',root): agent.status('waiting','a'*40)
            value=json.loads((root/'public/status.json').read_text())
            self.assertEqual(set(value),{'state','target','current','error','updated_at'})
    def test_health_failure_rolls_back_only_unchanged_schema(self):
        for versions,should_switch in [(['25','25'],True),(['25','26'],False)]:
            with tempfile.TemporaryDirectory() as tmp:
                p=Path(tmp);old=p/'old';old.mkdir();current=p/'current';current.symlink_to(old)
                with patch.object(agent,'CURRENT',current),patch.object(agent,'schema',side_effect=versions),patch.object(agent,'run') as run,patch.object(agent,'main_sha',return_value='a'*40),patch.object(agent,'env_file',return_value={}),patch.object(agent.pwd,'getpwnam') as user,patch.object(agent.subprocess,'run') as active,patch.object(agent,'switch') as switch:
                    active.return_value.returncode=1
                    run.side_effect=lambda args,**kw: (_ for _ in ()).throw(RuntimeError('migration failed')) if args[0]=='/usr/bin/java' else None
                    with self.assertRaises(RuntimeError): agent.deploy(p/'new','a'*40)
                    self.assertEqual(switch.called,should_switch)

if __name__=='__main__': unittest.main()
