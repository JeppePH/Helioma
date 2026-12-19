; Helioma installer hooks (Tauri NSIS). Included by the generated installer.
;
; Windows Firewall: the engine listens for ArtPollReply from the LightNodes (UDP 6454) and, with
; remote access on, for the UI from other devices (TCP 8080). Without an inbound rule Windows asks
; on the first run, or silently blocks node discovery. A per-user install has no admin rights,
; so the rule is added through one UAC prompt, only in an interactive install and only when the
; rule is missing. Silent installs (in-app updates) never prompt: the rule from the first install
; stays, because the engine keeps the same path.

!define HELIOMA_FW_RULE "Helioma engine"

!macro NSIS_HOOK_POSTINSTALL
  IfSilent helioma_fw_done
  nsExec::Exec 'netsh advfirewall firewall show rule name="${HELIOMA_FW_RULE}"'
  Pop $0
  StrCmp $0 "0" helioma_fw_done
  ExecShellWait "runas" "netsh" 'advfirewall firewall add rule name="${HELIOMA_FW_RULE}" dir=in action=allow program="$INSTDIR\helioma-engine.exe" enable=yes profile=any' SW_HIDE
  helioma_fw_done:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  IfSilent helioma_fw_kept
  nsExec::Exec 'netsh advfirewall firewall show rule name="${HELIOMA_FW_RULE}"'
  Pop $0
  StrCmp $0 "0" 0 helioma_fw_kept
  ExecShellWait "runas" "netsh" 'advfirewall firewall delete rule name="${HELIOMA_FW_RULE}"' SW_HIDE
  helioma_fw_kept:
!macroend
