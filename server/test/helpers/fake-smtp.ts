export interface SmtpMessage {
  from: string
  to: string[]
  /** The DATA payload (headers and body), dot-unstuffed, CRLF line ends. */
  data: string
}

export interface SmtpLogin {
  user: string
  pass: string
}

type Session = { buffer: string; mode: 'command' | 'data' | 'auth-plain' | 'auth-user' | 'auth-pass'; from: string; to: string[]; lines: string[]; user: string }

const decode = (base64: string) => Buffer.from(base64, 'base64').toString()
const address = (line: string) => /<([^>]*)>/.exec(line)?.[1] ?? ''

/** A plain SMTP server on 127.0.0.1: no STARTTLS, any credentials pass and land decoded in `logins`, accepted mails in `messages`. `failData` refuses every mail after DATA. */
export async function startFakeSmtp(opts: { failData?: boolean } = {}): Promise<{ port: number; messages: SmtpMessage[]; logins: SmtpLogin[]; stop(): Promise<void> }> {
  const messages: SmtpMessage[] = []
  const logins: SmtpLogin[] = []

  /** AUTH PLAIN: base64 of `<authzid>\0<user>\0<pass>`. */
  const plain = (base64: string): string => {
    const [, user = '', pass = ''] = decode(base64).split('\0')
    logins.push({ user, pass })
    return '235 Authenticated'
  }

  const reply = (s: Session, line: string): string => {
    if (s.mode === 'data') {
      if (line !== '.') {
        s.lines.push(line.startsWith('.') ? line.slice(1) : line)
        return ''
      }
      s.mode = 'command'
      if (opts.failData) return '554 Transaction failed'
      messages.push({ from: s.from, to: s.to, data: s.lines.join('\r\n') })
      return '250 OK'
    }
    if (s.mode === 'auth-user') {
      s.user = decode(line)
      s.mode = 'auth-pass'
      return '334 UGFzc3dvcmQ6'
    }
    if (s.mode === 'auth-pass') {
      s.mode = 'command'
      logins.push({ user: s.user, pass: decode(line) })
      return '235 Authenticated'
    }
    if (s.mode === 'auth-plain') {
      s.mode = 'command'
      return plain(line)
    }
    const command = line.toUpperCase()
    if (command.startsWith('EHLO')) return '250-fake\r\n250 AUTH PLAIN LOGIN'
    if (command === 'AUTH PLAIN') {
      s.mode = 'auth-plain'
      return '334 '
    }
    if (command.startsWith('AUTH PLAIN ')) return plain(line.slice('AUTH PLAIN '.length))
    if (command === 'AUTH LOGIN') {
      s.mode = 'auth-user'
      return '334 VXNlcm5hbWU6'
    }
    if (command.startsWith('MAIL FROM:')) {
      s.from = address(line)
      s.to = []
      return '250 OK'
    }
    if (command.startsWith('RCPT TO:')) {
      s.to.push(address(line))
      return '250 OK'
    }
    if (command === 'DATA') {
      s.mode = 'data'
      s.lines = []
      return '354 Go ahead'
    }
    if (command === 'QUIT') return '221 Bye'
    return '502 Not implemented'
  }

  const server = Bun.listen<Session>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open(socket) {
        socket.data = { buffer: '', mode: 'command', from: '', to: [], lines: [], user: '' }
        socket.write('220 fake ESMTP\r\n')
      },
      data(socket, chunk) {
        const s = socket.data
        // latin1 keeps every byte, whatever the chunk boundaries.
        s.buffer += chunk.toString('latin1')
        for (let end = s.buffer.indexOf('\r\n'); end !== -1; end = s.buffer.indexOf('\r\n')) {
          const line = s.buffer.slice(0, end)
          s.buffer = s.buffer.slice(end + 2)
          const answer = reply(s, line)
          if (answer) socket.write(`${answer}\r\n`)
          if (answer.startsWith('221')) socket.end()
        }
      }
    }
  })
  return { port: server.port, messages, logins, stop: async () => server.stop(true) }
}
