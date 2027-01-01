# Owner-reviewed host operations script: install only into the existing protected monthly-restart.ps1.
# Uses existing reviewed TEST backup/stop and resume primitives. Never clears crash locks.
[CmdletBinding()]
param([switch]$Preview,[switch]$TestCycle,[switch]$SetTestBootDelay)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if($Preview -and $TestCycle){throw 'Choose Preview or TestCycle.'}
if($SetTestBootDelay -and !$TestCycle){throw 'TEST boot delay change requires the explicitly requested non-reboot test cycle.'}
$base='C:\ProgramData\FamilyCalendar'
$log=Join-Path $base 'monthly-restart.log'
$code='C:\Users\bobby\Projects\family-calendar-phase1-test-code'
$data='C:\Users\bobby\Projects\family-calendar-phase1-test-data'
$node=Join-Path $base 'Runtime\node-v24.22.1\node.exe'
$git=Join-Path $env:ProgramFiles 'Git\cmd\git.exe'
$test='Family Calendar Secure TEST'
$live='Family Calendar Server'
$backups=@('Family Calendar Backup Sender','Family Calendar Project Backup','Family Calendar Backup Catchup Sender','Family Calendar Backup Ack Processor','Family Calendar Backup Cleanup')
$hold=Join-Path $data 'MAINTENANCE-REVIEW'
function Log([string]$m){$line="$(Get-Date -Format s) $m";Add-Content -LiteralPath $log -Value $line;Write-Host $line}
function Need([bool]$value,[string]$message){if(!$value){throw $message}}
function InWindow {$now=Get-Date;return ($now.Day -eq 1 -and $now.Hour -eq 2 -and $now.Minute -lt 10)}
function Busy {@(Get-ScheduledTask | Where-Object {$_.TaskName -in $backups -and $_.State -eq 'Running'})}
function CheckHealth([int]$p){
 $h=Invoke-WebRequest -Uri "http://127.0.0.1:$p/api/health" -UseBasicParsing -TimeoutSec 5
 Need ($h.StatusCode -eq 200 -and ($h.Content|ConvertFrom-Json).status -ceq 'ok') "Health refused on $p"
}
function CheckDenial([int]$p){
 $status=0
 try{$h=Invoke-WebRequest -Uri "http://127.0.0.1:$p/api/events" -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 5;$status=[int]$h.StatusCode}
 catch{if($_.Exception.Response){$status=[int]$_.Exception.Response.StatusCode}}
 Need ($status -in @(401,403)) "Anonymous denial refused on $p"
}
function Pin([string]$dir,[string]$sha){
 Need ($sha -cmatch '^[a-f0-9]{40}$') 'Invalid review pin.'
 $head=((& $git -c ('safe.directory='+$dir.Replace('\','/')) -C $dir rev-parse HEAD 2>$null)|Out-String).Trim()
 Need ($LASTEXITCODE -eq 0 -and $head -ceq $sha) 'Reviewed checkout mismatch.'
}
function Preflight {
 Need ($env:COMPUTERNAME -ceq 'LAPTOP1502') 'Wrong host.'
 $profile=Get-CimInstance Win32_UserProfile|Where-Object {-not $_.Special -and $_.LocalPath -ieq 'C:\Users\bobby'}
 $caller=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 Need ($null -ne $profile -and $caller -in @('S-1-5-18',[string]$profile.SID)) 'Wrong operator.'
 if(!$Preview -and !$TestCycle){Need ($caller -ceq 'S-1-5-18') 'Monthly restart requires SYSTEM.'}
 foreach($p in @($node,$git,$code,$data,(Join-Path $data 'ACTIVE-TEST-REVIEW.json'))){
  $item=Get-Item -LiteralPath $p -Force
  Need (!(($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'Unexpected reparse point.'
 }
 foreach($key in @('NODE_OPTIONS','NODE_PATH','NODE_USE_ENV_PROXY','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','ELECTRON_RUN_AS_NODE')){
  Need ([string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($key))) 'Unexpected Node launch environment.'
 }
 $v=Get-Content -LiteralPath (Join-Path $data 'ACTIVE-TEST-REVIEW.json') -Raw|ConvertFrom-Json
 Need ($v.kind -ceq 'phase1-windows-active-test-review-v1' -and $v.site -ceq 'existing-secure-test' -and $v.testStartupApproved -eq $true -and $v.liveDeploymentAuthorized -eq $false -and $v.primaryHouseholdId -ceq 'primary-family' -and $v.gatewayPort -eq 13004) 'Unreviewed TEST.'
 Pin $code $v.candidateSha
 Pin 'C:\Users\bobby\Projects\family-calendar-test-security-stage' $v.legacyTestSha
 Pin 'C:\Users\bobby\Projects\family-calendar-live-auth-candidate' $v.liveSha
 $dirty=@(& $git -c ('safe.directory='+$code.Replace('\','/')) -C $code status --porcelain --untracked-files=no)
 Need ($LASTEXITCODE -eq 0 -and $dirty.Count -eq 0) 'TEST source is dirty.'
 Need ((Get-ScheduledTask -TaskName $test).State -ceq 'Running' -and (Get-ScheduledTask -TaskName $live).State -ceq 'Running') 'Both calendars must be running.'
 foreach($name in @('Family Calendar Auto Deploy','Family Calendar Auto Preview','Family Calendar Secure TEST Auto Deploy','Family Calendar Secure LIVE Auto Deploy')){
  Need ((Get-ScheduledTask -TaskName $name).State -ceq 'Disabled') 'Unexpected deployment task state.'
 }
 Need (!(Test-Path -LiteralPath $hold) -and !(Test-Path -LiteralPath (Join-Path $data 'DO-NOT-START.json')) -and !(Test-Path -LiteralPath (Join-Path $data 'ACTIVATION-IN-PROGRESS.json')) -and !(Test-Path -LiteralPath (Join-Path $data 'supervisor-state\.family-calendar-private-supervisor-REQUIRES-REVIEW.json'))) 'Existing TEST hold; do not reboot.'
 foreach($p in @(3001,13003,13004)){CheckHealth $p;CheckDenial $p}
}
# Fixed-path SYSTEM-compatible bridge to the same reviewed local-control code.
# No flag to override the backup, gate, pin, locks, or pre-existing maintenance hold.
$control=@'
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
const [codeInput,rootInput,mode,id]=process.argv.slice(2);
function need(v){if(!v)throw Error('Reviewed planned maintenance refused.');}
function dir(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink());return fs.realpathSync(p);}
try{
 need(process.platform==='win32' && ['request','archive'].includes(mode));
 const code=dir(codeInput),root=dir(rootInput);
 need(path.basename(code)==='family-calendar-phase1-test-code'&&path.basename(root)==='family-calendar-phase1-test-data'&&path.dirname(root)===path.dirname(code)&&path.basename(path.dirname(code)).toLowerCase()==='projects');
 const reviewFile=path.join(root,'ACTIVE-TEST-REVIEW.json'),stat=fs.lstatSync(reviewFile);
 need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size<=8192);
 const raw=fs.readFileSync(reviewFile,'utf8'),r=JSON.parse(raw),sha=/^[a-f0-9]{40}$/;
 need(r.kind==='phase1-windows-active-test-review-v1'&&r.site==='existing-secure-test'&&r.testStartupApproved===true&&r.liveDeploymentAuthorized===false&&r.primaryHouseholdId==='primary-family'&&r.gatewayPort===13004&&[r.candidateSha,r.legacyTestSha,r.liveSha].every(x=>sha.test(x??'')));
 const server=dir(path.join(code,'Server'));
 const ctl=await import(pathToFileURL(path.join(server,'private-phase1-local-maintenance-control.mjs')));
 if(mode==='request'){
  need(!id);ctl.assertLocalMaintenanceClear(root);
  console.log(JSON.stringify(ctl.createLocalBackupStopRequest(root)));
 }else{
  need(/^[a-f0-9]{32}$/.test(id??''));
  const ps=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  function host(){
   const result=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(code,'scripts','assert-private-phase1-windows-launch-host.ps1'),'-Mode','MaintenanceResume','-ExpectedCandidateSha',r.candidateSha,'-ExpectedInstalledTestSha',r.legacyTestSha,'-ExpectedLiveSha',r.liveSha],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:1024*1024});
   need(!result.error&&result.status===0&&result.stdout.trim()==='PHASE1_WINDOWS_RESUME_HOST=PASS | TEST_ONLY=YES'&&fs.readFileSync(reviewFile,'utf8')===raw);
  }
  host();
  const storageRoot=dir(path.join(root,'data')),central=dir(path.join(storageRoot,'central')),identityDatabasePath=path.join(central,'identity.db');
  const st=fs.lstatSync(identityDatabasePath);
  need(path.dirname(storageRoot)===root&&path.dirname(central)===storageRoot&&st.isFile()&&!st.isSymbolicLink()&&st.nlink===1);
  const options={root,storageRoot,identityDatabasePath,serverDirectory:server,primaryHouseholdId:r.primaryHouseholdId,expectedRequestId:id};
  const checked=ctl.reviewLocalMaintenanceResume(options);
  need(checked.verifiedBackup===true&&checked.originalDataUnchanged===true&&checked.writerLocksClear===true);
  host();
  const result=ctl.archiveCompletedLocalMaintenanceHold(options);
  need(result.requestId===id&&result.holdReleased===true&&result.archivePreserved===true);
  console.log(JSON.stringify(result));
 }
}catch{console.error('PLANNED_TEST_MAINTENANCE=REFUSED | MANUAL_REVIEW_REQUIRED=YES');process.exitCode=1;}
'@
function Control([string]$mode,[string]$id=''){
 $argsList=@('--input-type=module','-',$code,$data,$mode)
 if($id){$argsList+=@($id)}
 $raw=@($control|& $node @argsList)
 Need ($LASTEXITCODE -eq 0 -and $raw.Count -eq 1) 'Reviewed TEST maintenance failed.'
 return ($raw[0]|ConvertFrom-Json)
}
function ResumeTest {
 Need ((Get-ScheduledTask -TaskName $test).State -ceq 'Ready') 'TEST is not Ready.'
 CheckHealth 3001
 Start-ScheduledTask -TaskName $test
 $deadline=(Get-Date).AddMinutes(2)
 do {
  $ready=$false
  try{CheckHealth 13004;$ready=$true}catch{}
  if(!$ready){Start-Sleep -Seconds 2}
 }until($ready -or (Get-Date) -ge $deadline)
 Need $ready 'TEST startup refused; manual review required.'
 foreach($p in @(3001,13003,13004)){CheckHealth $p;CheckDenial $p}
 Need ((Get-ScheduledTask -TaskName $test).State -ceq 'Running' -and (Get-ScheduledTask -TaskName $live).State -ceq 'Running') 'Final task verification failed.'
 Log 'TEST_LIFECYCLE_RESTART=PASS'
}
try{
 if(!$Preview -and !$TestCycle -and !(InWindow)){Log 'SKIPPED - Outside 2 AM monthly window';exit 0}
 Preflight
 if($Preview){Log 'PREVIEW PASSED - No stop or restart requested';exit 0}
 $deadline=(Get-Date).AddMinutes(4)
 do{
  $busy=@(Busy)
  if($busy.Count -eq 0){break}
  if($TestCycle -or (Get-Date) -ge $deadline -or !(InWindow)){Log 'SKIPPED - Backup tasks still busy';exit 0}
  Log ('Backup tasks busy: '+($busy.TaskName -join ', '))
  Start-Sleep -Seconds 15
 }while($true)
 if(!$TestCycle -and ((Get-Date).Minute -ge 5 -or !(InWindow))){Log 'SKIPPED - Insufficient time for coordinated TEST shutdown';exit 0}
 Preflight
 if(@(Busy).Count -ne 0){Log 'SKIPPED - Backup task started';exit 0}
 $req=Control 'request'
 Need ($req.backupStopRequested -eq $true -and $req.requestId -cmatch '^[a-f0-9]{32}$') 'Invalid TEST stop request.'
 Log ('Requested reviewed TEST backup and stop: '+$req.requestId)
 $receipt=Join-Path $hold 'RECEIPT.json'
 $deadline=(Get-Date).AddMinutes(5)
 while(!(Test-Path -LiteralPath $receipt) -or (Get-ScheduledTask -TaskName $test).State -ceq 'Running'){
  Need ((Get-Date) -lt $deadline) 'TEST clean shutdown timed out; retain hold, no reboot.'
  Start-Sleep -Seconds 2
 }
 $check=Get-Content -LiteralPath $receipt -Raw|ConvertFrom-Json
 Need ($check.result -ceq 'PASS' -and $check.requestId -ceq $req.requestId -and (Get-ScheduledTask -TaskName $test).State -ceq 'Ready') 'TEST receipt or task mismatch.'
 Disable-ScheduledTask -TaskName $test|Out-Null
 if($SetTestBootDelay){
  # Change ONLY the existing TEST boot trigger, while it is cleanly stopped and fenced.
  # The installer must preserve the original task XML before invoking this option.
  $tt=Get-ScheduledTask -TaskName $test
  $triggers=@($tt.Triggers)
  Need ($tt.State -ceq 'Disabled' -and $triggers.Count -eq 1 -and $triggers[0].CimClass.CimClassName -ceq 'MSFT_TaskBootTrigger' -and $triggers[0].Enabled -eq $true) 'Unexpected TEST boot trigger.'
  $actionBefore=($tt.Actions|Select-Object Execute,Arguments,WorkingDirectory|ConvertTo-Json -Compress)
  $principalBefore=($tt.Principal|Select-Object UserId,LogonType,RunLevel|ConvertTo-Json -Compress)
  $trigger=New-ScheduledTaskTrigger -AtStartup
  $trigger.Delay='PT2M'
  Set-ScheduledTask -TaskName $test -Trigger $trigger|Out-Null
  $tt=Get-ScheduledTask -TaskName $test
  Need ($tt.State -ceq 'Disabled' -and @($tt.Triggers).Count -eq 1 -and $tt.Triggers[0].CimClass.CimClassName -ceq 'MSFT_TaskBootTrigger' -and $tt.Triggers[0].Delay -ceq 'PT2M' -and $tt.Triggers[0].Enabled -eq $true -and ($tt.Actions|Select-Object Execute,Arguments,WorkingDirectory|ConvertTo-Json -Compress) -ceq $actionBefore -and ($tt.Principal|Select-Object UserId,LogonType,RunLevel|ConvertTo-Json -Compress) -ceq $principalBefore -and $tt.Settings.RestartCount -eq 0 -and $tt.Settings.MultipleInstances -ceq 'IgnoreNew') 'TEST boot trigger verification refused.'
  Log 'TEST_BOOT_DELAY=PT2M | LIVE_UNCHANGED=YES'
 }
 $archive=Control 'archive' $req.requestId
 Need ($archive.holdReleased -eq $true -and $archive.archivePreserved -eq $true -and $archive.requestId -ceq $req.requestId -and !(Test-Path -LiteralPath $hold)) 'TEST archive refused.'
 Log ('TEST_CLEAN_STOP=PASS | BACKUP='+$archive.backupName)
 Enable-ScheduledTask -TaskName $test|Out-Null
 Need ((Get-ScheduledTask -TaskName $test).State -ceq 'Ready' -and !(Get-NetTCPConnection -State Listen -LocalPort 13004 -ErrorAction SilentlyContinue)) 'TEST unexpectedly restarted; no reboot.'
 if($TestCycle -or !(InWindow) -or @(Busy).Count -ne 0){
  ResumeTest
  Log 'No Windows reboot requested'
  exit 0
 }
 CheckHealth 3001
 Log 'Requesting monthly restart after verified TEST clean stop'
 & "$env:SystemRoot\System32\shutdown.exe" /r /t 0
 if($LASTEXITCODE -ne 0){Log 'Restart request failed; restoring TEST';ResumeTest;exit 1}
}catch{
 Log ('ERROR - '+$_.Exception.Message+' | No forced reboot; manual review if TEST stopped')
 exit 1
}
