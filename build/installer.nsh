!macro customInstall
  ; Refresh cached shortcuts after the Windows installer updates the app icon.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
