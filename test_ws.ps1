Add-Type -AssemblyName System.Net.WebSockets

$ws = New-Object System.Net.WebSockets.ClientWebSocket
try {
  $connectTask = $ws.ConnectAsync([System.Uri]"ws://10.0.0.23:4001/ws", [System.Threading.CancellationToken]::None)
  if ($connectTask.Wait(5000)) {
    if ($ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
      Write-Host "WebSocket connected!"
      $msg = '{"topic":"ar_makeup:lobby","event":"phx_join","payload":{},"ref":"1"}'
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($msg)
      $sendTask = $ws.SendAsync([ArraySegment[byte]]::new($bytes), [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [System.Threading.CancellationToken]::None)
      if ($sendTask.Wait(2000)) {
        Write-Host "Sent join message"
        $buffer = New-Object byte[] 4096
        $recvTask = $ws.ReceiveAsync([ArraySegment[byte]]::new($buffer), [System.Threading.CancellationToken]::None)
        if ($recvTask.Wait(5000)) {
          if ($recvTask.Result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Text) {
            $text = [System.Text.Encoding]::UTF8.GetString($buffer, 0, $recvTask.Result.Count)
            Write-Host "Response: $text"
          }
        } else { Write-Host "Receive timed out" }
      }
    } else { Write-Host "State: $($ws.State)" }
  } else { Write-Host "Connect timed out" }
} catch { Write-Host "Error: $_" }
$ws.Dispose()
