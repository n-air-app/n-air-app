/* global WScript, GetObject, Enumerator */
'use strict';

// Windows Script Host JScript (ES3): JSON is not a built-in. Escape every UTF-16
// code unit to keep redirected output ASCII, including non-ASCII process names.
function quote(value) {
  var text = String(value);
  var result = '"';
  for (var index = 0; index < text.length; index++) {
    result += '\\u' + ('0000' + text.charCodeAt(index).toString(16)).slice(-4);
  }
  return result + '"';
}

// Owned fixed query only: do not accept executable names, PIDs or query arguments.
var service = GetObject('winmgmts:{impersonationLevel=impersonate}!\\\\.\\root\\cimv2');
var processes = new Enumerator(service.ExecQuery('SELECT ProcessId, ParentProcessId, Name FROM Win32_Process'));
var entries = [];
for (; !processes.atEnd(); processes.moveNext()) {
  var entry = processes.item();
  entries.push('{"ProcessId":' + Number(entry.ProcessId)
    + ',"ParentProcessId":' + Number(entry.ParentProcessId)
    + ',"Name":' + quote(entry.Name) + '}');
}
WScript.Echo('[' + entries.join(',') + ']');
