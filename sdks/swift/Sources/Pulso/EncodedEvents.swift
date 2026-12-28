import Foundation

/// The encoded copy of each queued event, so that saving the queue only encodes the new ones. Events never
/// change once they are queued, and each has its own ID.
struct EncodedEvents {
  private var copies: [String: Data] = [:]

  /// The same JSON array as `JSONSerialization.data(withJSONObject: events)`. Forgets the events that left the queue.
  mutating func array(_ events: [Properties]) throws -> Data {
    var kept: [String: Data] = [:]
    kept.reserveCapacity(events.count)
    var array = Data("[".utf8)
    for (index, event) in events.enumerated() {
      let id = event["id"] as? String
      let copy = try id.flatMap { copies[$0] } ?? JSONSerialization.data(withJSONObject: event)
      if let id { kept[id] = copy }
      if index > 0 { array.append(UInt8(ascii: ",")) }
      array.append(copy)
    }
    array.append(UInt8(ascii: "]"))
    copies = kept
    return array
  }
}
