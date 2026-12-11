# SFTP-передача: формализация метода

Реализация — `src/main/sftp/manager.ts` (`SftpManager.download` / `SftpManager.upload`),
IPC-контракт — `src/shared/ipc-contract.ts` (`sftp:download`, `sftp:upload`, `sftp:progress`).

Метод — потоковая передача файла через подсистему SFTP (ssh2) с почанковым прогрессом
и явной пометкой неполного файла при обрыве. Скачивание и загрузка симметричны:
отличаются только источником размера (`stat` vs `statSync`) и событием завершения
(`finish` локального потока записи против `close` потока записи SFTP).

---

## 1. LaTeX псевдокод

```latex
\begin{algorithm}[t]
\caption{SFTP-передача с прогрессом и пометкой неполного файла}
\label{alg:sftp-transfer}
\begin{algorithmic}[1]
\Require id сессии $s$, путь источника $p_{\text{src}}$, путь назначения $p_{\text{dst}}$,
        направление $d \in \{\textsc{download}, \textsc{upload}\}$, id операции $o$
\Ensure файл назначения записан целиком, либо помечен как неполный при ошибке;
        на каждом чанке эмитится событие прогресса
\State $name \gets \textsc{Basename}(p_{\text{src}})$
\State $total \gets \textsc{Size}(p_{\text{src}})$ \Comment{download: \texttt{sftp.stat}; upload: \texttt{statSync}}
\State $transferred \gets 0$
\State открыть поток чтения $R$ по $p_{\text{src}}$ и поток записи $W$ по $p_{\text{dst}}$
\State $R$.\textsc{onError} $\gets \textsc{Fail}$; $W$.\textsc{onError} $\gets \textsc{Fail}$
\State $W$.\textsc{onDone} $\gets \textsc{Complete}$ \Comment{download: \texttt{finish}; upload: \texttt{close}}
\For{каждый чанк $c$, выданный $R$}
    \State $transferred \gets transferred + |c|$
    \State \textsc{Emit}$(o, d, name, transferred, total, \text{done} = \textbf{false})$
\EndFor
\Statex
\Function{Complete}{}
    \State \textsc{Emit}$(o, d, name, transferred, total, \text{done} = \textbf{true})$
    \State разрешить промис (успех)
\EndFunction
\Function{Fail}{$e$}
    \State \textsc{Emit}$(o, d, name, transferred, total, \text{done} = \textbf{true}, error = e)$
        \Comment{файл назначения остаётся частичным — помечается в UI}
    \State отклонить промис ($e$)
\EndFunction
\end{algorithmic}
\end{algorithm}
```

Замечание: цикл по чанкам (строки 8–11) реализуется реактивно — событие
`'data'` потока чтения, а не явной итерацией; слияние потоков выполняет `R.pipe(W)`.
В псевдокоде это эквивалентно циклу по доставленным чанкам.

---

## 2. UML — диаграмма классов

```mermaid
classDiagram
    class SftpManager {
        -sessions: Map~string, Session~
        +open(host, credential, sessionId) Result
        +list(sessionId, path) SftpEntry[]
        +localList(path) LocalEntry[]
        +mkdir(sessionId, path)
        +rename(sessionId, from, to)
        +remove(sessionId, path, isDir)
        +download(sessionId, remotePath, localPath, onProgress, opId)
        +upload(sessionId, localPath, remotePath, onProgress, opId)
        +close(sessionId)
        +closeAll()
    }
    class Client {
        +connect(config)
        +sftp(cb)
        +end()
    }
    class SFTPWrapper {
        +stat(path, cb)
        +readdir(path, cb)
        +mkdir(path, cb)
        +rename(from, to, cb)
        +unlink(path, cb)
        +rmdir(path, cb)
        +createReadStream(path) ReadStream
        +createWriteStream(path) WriteStream
    }
    class TransferProgress {
        +sessionId: string
        +opId: string
        +direction: download|upload
        +name: string
        +transferred: number
        +total: number
        +done: boolean
        +error?: string
    }
    SftpManager --> Client
    SftpManager --> SFTPWrapper
    SftpManager --> TransferProgress : emits
```

## 3. UML — диаграмма последовательности (скачивание)

```mermaid
sequenceDiagram
    participant R as Renderer
    participant I as ipcMain
    participant M as SftpManager
    participant S as SFTPWrapper
    participant F as fs
    R->>I: sftp:download (sessionId, remotePath, localPath)
    I->>M: download(sessionId, remotePath, localPath, onProgress, opId)
    M->>S: stat(remotePath)
    S-->>M: attrs.size = total
    M->>S: createReadStream(remotePath)
    M->>F: createWriteStream(localPath)
    loop каждый чанк
        S-->>M: data(chunk)
        M->>I: broadcast sftp:progress (transferred, total, done=false)
        I->>R: прогресс
    end
    F-->>M: finish
    M->>I: broadcast sftp:progress (done=true)
    I->>R: готово
    M-->>I: resolve
    I-->>R: ok
    alt ошибка потока
        S-->>M: error(e) | F-->>M: error(e)
        M->>I: broadcast sftp:progress (done=true, error)
        I->>R: файл помечен неполным
        M-->>I: reject(e)
    end
```

---

## 4. Анализ сложности

```latex
\begin{proposition}[Вычислительная сложность]
\label{prop:sftp-complexity}
Алгоритм~\ref{alg:sftp-transfer} обрабатывает файл за время $O(N)$ и использует
$O(B)$ дополнительной памяти, где $N = \lceil total / B \rceil$ — число чанков,
а $B$ — размер буфера потока (задаётся реализацией ssh2/node).
\end{proposition}

\begin{proof}
Каждый чанк обрабатывается один раз за $O(1)$: инкремент счётчика и формирование
события прогресса. Доминирует потоковый ввод-вывод (сеть/диск), а не вычисления,
поэтому $O(N)$ по числу чанков. Память постоянна: в каждый момент в буфере находится
не более одного чанка, частично записанный файл назначения лежит на диске.
\end{proof}
```

---

## 5. Сверка псевдокода и реализации

| Строка псевдокода | Реализация (`src/main/sftp/manager.ts`) | Совпадает |
|---|---|---|
| `\Require` параметры | сигнатуры `download(sessionId, remotePath, localPath, onProgress, opId)` / `upload(sessionId, localPath, remotePath, onProgress, opId)` | ✓ |
| `name ← Basename(p_src)` | `basename(remotePath)` (download) / `basename(localPath)` (upload) | ✓ |
| `total ← Size(p_src)` | `s.sftp.stat(...)` → `stat.size` (download) / `statSync(localPath).size` (upload) | ✓ |
| потоки `R`, `W` | `s.sftp.createReadStream` + `createWriteStream` (download); `createReadStream` + `s.sftp.createWriteStream` (upload) | ✓ |
| цикл по чанкам | `rs.on('data', (chunk) => { transferred += chunk.length; onProgress({... done:false}) })` | ✓ |
| `Complete` | download: `ws.on('finish')`; upload: `ws.on('close')` → `onProgress({done:true})`, `resolve()` | ✓ |
| `Fail(e)` | `ws.on('error')` и `rs.on('error')` → `onProgress({done:true, error})`, `reject(e)` | ✓ |
| пометка неполного файла | финальное `onProgress({done:true, error})` → `SftpPane` показывает «файл неполный (transferred из total)» | ✓ |

Классы `SftpManager`, `Client`, `SFTPWrapper`, `TransferProgress` существуют в коде:
первые два — из `ssh2`, `TransferProgress` — из `src/shared/ipc-contract.ts`.

## Требуемые пакеты LaTeX

```latex
\usepackage{algorithm}
\usepackage{algorithmicx}
\usepackage{algpseudocode}
\usepackage{textcomp}   % для \textsc
```
