import { StringDecoder } from 'node:string_decoder'

const continuation = (byte) => (byte & 0xc0) === 0x80

export class TerminalOutput {
  #buffer
  #decoder = new StringDecoder('utf8')
  #end = 0

  constructor(capacity = 512 * 1024) {
    if (!Number.isSafeInteger(capacity) || capacity < 4) throw new RangeError('Output capacity is too small')
    this.#buffer = Buffer.allocUnsafe(capacity)
  }

  write(chunk) {
    this.#append(Buffer.from(this.#decoder.write(chunk), 'utf8'))
  }

  end() {
    this.#append(Buffer.from(this.#decoder.end(), 'utf8'))
  }

  #append(data) {
    const oldEnd = this.#end
    this.#end += data.length
    if (!data.length) return
    const capacity = this.#buffer.length
    const pointer = Math.max(oldEnd, this.#end - capacity)
    const chunk = data.subarray(pointer - oldEnd)
    const index = pointer % capacity
    const written = chunk.copy(this.#buffer, index)
    if (written < chunk.length) chunk.copy(this.#buffer, 0, written)
  }

  read(since = 0, allowance = 128 * 1024) {
    if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(allowance) || allowance < 4) {
      throw new RangeError('Invalid terminal cursor or read size')
    }
    const capacity = this.#buffer.length
    let oldest = Math.max(0, this.#end - capacity)
    while (oldest < this.#end && continuation(this.#buffer[oldest % capacity])) oldest++
    let start = Math.min(this.#end, Math.max(since, oldest))
    while (start < this.#end && continuation(this.#buffer[start % capacity])) start++
    let stop = Math.min(this.#end, start + allowance)
    while (stop < this.#end && stop > start && continuation(this.#buffer[stop % capacity])) stop--
    const index = start % capacity
    const size = stop - start
    const first = this.#buffer.subarray(index, Math.min(capacity, index + size))
    const data = first.length === size ? first : Buffer.concat([first, this.#buffer.subarray(0, size - first.length)])
    return {
      text: data.toString('utf8'), cursor: stop, baseCursor: oldest, endCursor: this.#end,
      dropped: since < oldest, hasMore: stop < this.#end,
    }
  }
}
