!macro registerProtocol Protocol
  DetailPrint "Register ${Protocol} URI Handler"
	DeleteRegKey HKCU "Software\Classes\${Protocol}"
	WriteRegStr HKCU "Software\Classes\${Protocol}" "" "URL:${Protocol}"
	WriteRegStr HKCU "Software\Classes\${Protocol}" "URL Protocol" ""
	WriteRegStr HKCU "Software\Classes\${Protocol}\shell" "" ""
	WriteRegStr HKCU "Software\Classes\${Protocol}\shell\Open" "" ""
	WriteRegStr HKCU "Software\Classes\${Protocol}\shell\Open\command" "" '"$appExe" "%1"'
!macroend

!macro unregisterProtocol Protocol
	DeleteRegKey HKCU "Software\Classes\${Protocol}"
!macroend

# English
LangString failed_install 1033 "WARNING: N Air was unable to install the latest Visual C++ Redistributable package from Microsoft. (exit code: $1)"
LangString require_restart 1033 "You must restart your computer to complete the installation."
LangString failed_download 1033 "WARNING: N Air was unable to download the latest Visual C++ Redistributable package from Microsoft."

# Japanese
LangString failed_install 1041 "警告: Microsoft の最新の Visual C++ 再頒布可能パッケージのインストールができませんでした。(終了コード: $1)"
LangString require_restart 1041 "インストールを完了するには、コンピューターを再起動してください。"
LangString failed_download 1041 "警告: Microsoft から最新の Visual C++ 再頒布可能パッケージをダウンロードできませんでした。"

; 自動更新のときに、インストール済みの Visual C++ ランタイムをそのまま使ってよい下限 (14.x の x)
; ランタイムは、同梱する DLL のビルドに使ったツールセット以上の版でなければならない。
; 古いと、std::mutex のロックで落ちるなどの不具合が起きる (issue #1644)
; 同梱する DLL との対応は electron-builder/vcredist-min-version.test.js で確認している
!define VCREDIST_MIN_MINOR 50

!macro customInstall
  ; --updated引数のチェック
  ${GetParameters} $R0
  ${GetOptions} $R0 "--updated" $R1
  
  ; エラーがない場合は--updated引数が存在
  ${IfNot} ${Errors}
    DetailPrint "Update mode: Checking Visual C++ Redistributable status..."
    ReadRegStr $2 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Version"
    ; 値がなければ空文字になり、数値の比較では 0 として扱われる
    ReadRegDWORD $3 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Minor"
    ${If} $2 != ""
    ${AndIf} $3 >= ${VCREDIST_MIN_MINOR}
      DetailPrint "Visual C++ Redistributable is already installed (Version: $2). Skipping download and installation."
      Goto vcredist_skip
    ${EndIf}
  ${EndIf}
  
  ; vc_redistのインストール処理
  DetailPrint "Downloading and installing Visual C++ Redistributable..."
  NSISdl::download https://aka.ms/vc14/vc_redist.x64.exe "$INSTDIR\vc_redist.x64.exe"  

  ${If} ${FileExists} `$INSTDIR\vc_redist.x64.exe`
    ; GetOptions で --updated が無いとエラーフラグが立ったままなので、ExecWait の前に消す
    ClearErrors
    ExecWait '$INSTDIR\vc_redist.x64.exe /passive /norestart' $1
    ${If} ${Errors}
      ; 起動自体に失敗した (セキュリティソフトによるブロックなど)。この場合 $1 は不定なので上書きする
      StrCpy $1 'launch failed'
    ${EndIf}

    ; 0: 成功 / 3010: 成功(再起動が必要)
    ; 1638 (ERROR_PRODUCT_VERSION): より新しい版がインストール済み (Visual Studio 同梱版など)
    ;   aka.ms の配布版より新しいランタイムが入っている環境で発生する。ランタイムは使えるので、警告は出さずにスキップする
    ${If} $1 == '1638'
      ReadRegStr $2 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Version"
      DetailPrint "A newer Visual C++ Redistributable is already installed (Version: $2). Skipped installation."
    ${ElseIf} $1 != '0'
    ${AndIf} $1 != '3010'
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(failed_install)"
    ${EndIf}

    # ${If} $1 == '3010'
    #     MessageBox MB_OK|MB_ICONEXCLAMATION "$(require_restart)"
    # ${EndIf}

    ; インストール後にファイルを削除
    Delete "$INSTDIR\vc_redist.x64.exe"

  ${Else}
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(failed_download)"
  ${EndIf}

  vcredist_skip:

  FileOpen $0 "$INSTDIR\installername" w
  FileWrite $0 $EXEFILE
  FileClose $0

  !insertMacro registerProtocol "n-air-app"
!macroend

!include "MUI2.nsh"
!include "nsDialogs.nsh"

Var Dialog
Var CheckBox
Var Label
var /GLOBAL CheckBoxState

!macro customUninstallPage
  UninstPage custom un.removeAppDataPage un.removeAppDataPageLeave

  Function un.removeAppDataPage
    nsDialogs::Create 1018
    Pop $Dialog

    ; 既にアンインストールは完了してしまっているためキャンセルボタンは無効化する
    GetDlgItem $0 $HWNDPARENT 2
    EnableWindow $0 0

    ${NSD_CreateCheckbox} 10u 40u 200u 12u "アプリデータを削除する"
    Pop $CheckBox
    ${NSD_SetState} $CheckBox 0
    ${If} $CheckBoxState == ${BST_CHECKED}
      ${NSD_SetState} $CheckBox ${BST_CHECKED}
    ${EndIf}

    ${NSD_CreateLabel} 20u 54u 190u 36u "N Air上で設定したデータを完全に削除します。$\nアプリが起動できなくなってしまった場合は、アプリデータの削除をした上で再インストールをお試しください。"
    Pop $Label

    nsDialogs::Show
  FunctionEnd

  Function un.removeAppDataPageLeave
    ${NSD_GetState} $CheckBox $CheckBoxState
    ${If} $CheckBoxState == ${BST_CHECKED}
        ; change APPDATA ProgramData to Roming
        SetShellVarContext current
        RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    ${EndIf}
  FunctionEnd

  ; MUI_UNPAGE_FINISHの戻るボタンを無効化する
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.disableBack
  Function un.disableBack
    Push $0
    GetDlgItem $0 $HWNDPARENT 3
    EnableWindow $0 0
    Pop $0
  FunctionEnd
!macroend

!macro customUninstall
  !insertMacro unregisterProtocol "n-air-app"
!macroend
