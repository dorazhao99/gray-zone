import AppKit
import QuartzCore

struct OverlayProfileMetric {
    var count = 0
    var slowCount = 0
    var totalNanoseconds: UInt64 = 0
    var maxNanoseconds: UInt64 = 0
}

@MainActor
final class OverlayProfiler {
    static let shared = OverlayProfiler()

    private let enabled = ProcessInfo.processInfo.environment["OBSERVER_OVERLAY_TIMINGS"] == "1"
    private let emitIntervalNanoseconds: UInt64 = 2_000_000_000
    private var metrics: [String: OverlayProfileMetric] = [:]
    private var lastEmitNanoseconds = DispatchTime.now().uptimeNanoseconds

    var isEnabled: Bool { enabled }

    /// Records how long a debounced flush waited in its timer queue, splitting
    /// the intended debounce interval from the *overrun* — the excess beyond the
    /// interval, which only accrues when the run loop was starved (wrong mode,
    /// main thread blocked). A healthy 200ms debounce shows up as ~0 overrun; a
    /// starved one shows the stall directly and trips the slow-log threshold.
    func recordQueueWait(_ name: String, waitedNanoseconds: UInt64, scheduledInterval: TimeInterval) {
        guard enabled else { return }
        addElapsed(name, nanoseconds: waitedNanoseconds)
        let intervalNs = UInt64(max(0, scheduledInterval) * 1_000_000_000)
        let overrun = waitedNanoseconds > intervalNs ? waitedNanoseconds - intervalNs : 0
        addElapsed(name + ".overrun", nanoseconds: overrun, slowMs: 16)
    }

    func record<T>(_ name: String, slowMs: Double? = nil, _ body: () -> T) -> T {
        guard enabled else {
            return body()
        }

        let startedAt = DispatchTime.now().uptimeNanoseconds
        let result = body()
        addElapsed(
            name,
            nanoseconds: DispatchTime.now().uptimeNanoseconds - startedAt,
            slowMs: slowMs
        )
        return result
    }

    func increment(_ name: String) {
        guard enabled else { return }
        var metric = metrics[name] ?? OverlayProfileMetric()
        metric.count += 1
        metrics[name] = metric
        emitIfNeeded()
    }

    func addElapsed(_ name: String, nanoseconds: UInt64, slowMs: Double? = nil) {
        guard enabled else { return }

        var metric = metrics[name] ?? OverlayProfileMetric()
        metric.count += 1
        metric.totalNanoseconds += nanoseconds
        metric.maxNanoseconds = max(metric.maxNanoseconds, nanoseconds)

        if let slowMs,
           Double(nanoseconds) / 1_000_000 >= slowMs {
            metric.slowCount += 1
            write(
                String(
                    format: "[overlay timings] swift slow %@ elapsed_ms=%.2f threshold_ms=%.2f",
                    name,
                    Double(nanoseconds) / 1_000_000,
                    slowMs
                )
            )
        }

        metrics[name] = metric
        emitIfNeeded()
    }

    private func emitIfNeeded() {
        let now = DispatchTime.now().uptimeNanoseconds
        guard now - lastEmitNanoseconds >= emitIntervalNanoseconds else { return }
        emit(now: now)
    }

    private func emit(now: UInt64) {
        guard !metrics.isEmpty else {
            lastEmitNanoseconds = now
            return
        }

        let lines = metrics.keys.sorted().map { key -> String in
            let metric = metrics[key] ?? OverlayProfileMetric()
            let totalMs = Double(metric.totalNanoseconds) / 1_000_000
            let averageMs = metric.count > 0 ? totalMs / Double(metric.count) : 0
            let maxMs = Double(metric.maxNanoseconds) / 1_000_000
            return String(
                format: "[overlay timings] swift %@ count=%d total_ms=%.2f avg_ms=%.3f max_ms=%.2f slow=%d",
                key,
                metric.count,
                totalMs,
                averageMs,
                maxMs,
                metric.slowCount
            )
        }
        write(lines.joined(separator: "\n"))
        metrics.removeAll()
        lastEmitNanoseconds = now
    }

    private func write(_ message: String) {
        FileHandle.standardError.write(Data((message + "\n").utf8))
    }
}

