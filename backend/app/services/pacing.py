"""Send pacing: how long to wait between emails.

Three modes, chosen per campaign:
  auto   - spread "max emails per day" evenly over the daily window; the gap shrinks as the number grows
  custom - each mailbox waits a random delay between delay_min and delay_max seconds
  sender - each mailbox uses the min/max delay configured on the sender account

The same functions drive the engine and the estimate shown in the campaign wizard.
"""
import random
from dataclasses import dataclass

MODES = ("auto", "custom", "sender")


@dataclass
class Mailbox:
    daily_limit: int  # effective limit today (after warm-up)
    min_delay: int
    max_delay: int


def window_seconds(start: str, end: str) -> int:
    """Length of the daily sending window. An end at or before the start means it runs past midnight."""
    sh, sm = (int(x) for x in (start or "00:00").split(":"))
    eh, em = (int(x) for x in (end or "23:59").split(":"))
    secs = (eh * 60 + em - sh * 60 - sm) * 60
    return secs if secs > 0 else secs + 86400


def clamp_jitter(percent: int | None) -> float:
    return min(max((30 if percent is None else percent), 0), 90) / 100


def auto_gap(max_per_day: int, window_start: str, window_end: str, rate_per_minute: int, capacity: int) -> float | None:
    """Seconds between any two emails of the campaign in auto mode (None when nothing can be sent)."""
    target = min(max(max_per_day, 0), max(capacity, 0))
    if target <= 0:
        return None
    return max(window_seconds(window_start, window_end) / target, 60 / max(rate_per_minute, 1))


def jittered(value: float, jitter: float) -> float:
    return value * random.uniform(1 - jitter, 1 + jitter) if jitter > 0 else value


def estimate(
    mode: str,
    max_per_day: int,
    window_start: str,
    window_end: str,
    rate_per_minute: int,
    mailboxes: list[Mailbox],
    delay_min: int,
    delay_max: int,
    jitter_percent: int,
) -> dict:
    """What a full sending day looks like with these settings, plus warnings for the edge cases."""
    window = window_seconds(window_start, window_end)
    n = len(mailboxes)
    capacity = sum(max(m.daily_limit, 0) for m in mailboxes)
    rate_gap = 60 / max(rate_per_minute, 1)
    rate_cap = int(window / rate_gap)
    jitter = clamp_jitter(jitter_percent)
    warnings: list[str] = []
    out = {
        "mode": mode, "window_seconds": window, "mailboxes": n, "capacity": capacity, "target": max_per_day,
        "expected_per_day": 0, "gap_seconds": None, "gap_min_seconds": None, "gap_max_seconds": None,
        "mailbox_gap_seconds": None, "mailbox_gap_min_seconds": None, "mailbox_gap_max_seconds": None,
        "per_mailbox_per_day": 0, "hours_to_finish_day": None, "warnings": warnings,
    }
    if n == 0:
        warnings.append("No active mailbox is selected, so nothing can be sent.")
        return out
    if capacity == 0:
        warnings.append("The selected mailboxes have a daily limit of 0 today.")
        return out

    if mode == "auto":
        gap = auto_gap(max_per_day, window_start, window_end, rate_per_minute, capacity)
        expected = min(max_per_day, capacity, rate_cap)
        out.update(
            gap_seconds=gap, gap_min_seconds=gap * (1 - jitter), gap_max_seconds=gap * (1 + jitter),
            mailbox_gap_seconds=gap * n, mailbox_gap_min_seconds=gap * n * (1 - jitter),
            mailbox_gap_max_seconds=gap * n * (1 + jitter),
        )
        if capacity < max_per_day:
            warnings.append(
                f"The selected mailboxes allow {capacity:,} emails today in total, less than the {max_per_day:,} "
                f"you asked for. Raise their daily limits or add mailboxes to reach it."
            )
        share = -(-min(max_per_day, capacity) // n)  # ceil
        low = [m for m in mailboxes if m.daily_limit < share]
        if low and capacity >= max_per_day:
            warnings.append(
                f"{len(low)} mailbox(es) have a daily limit below their even share of {share:,}; "
                f"the other mailboxes will send the difference."
            )
        if max_per_day > rate_cap:
            warnings.append(
                f"The rate limit of {rate_per_minute}/minute allows at most {rate_cap:,} emails in this window. "
                f"Raise the rate limit to reach {max_per_day:,}."
            )
    else:
        if mode == "custom":
            lo, hi = min(delay_min, delay_max), max(delay_min, delay_max)
            per_box = [(lo, hi, m.daily_limit) for m in mailboxes]
        else:
            per_box = [(min(m.min_delay, m.max_delay), max(m.min_delay, m.max_delay), m.daily_limit) for m in mailboxes]
        possible = 0.0
        for lo, hi, limit in per_box:
            avg = max((lo + hi) / 2, rate_gap)
            possible += min(limit, window / avg)
        expected = int(min(max_per_day, possible, rate_cap))
        avg_all = sum((lo + hi) / 2 for lo, hi, _ in per_box) / n
        lo_all, hi_all = min(lo for lo, _, _ in per_box), max(hi for _, hi, _ in per_box)
        # the safety rate limit is a floor on every gap, so show what will really happen
        out.update(
            gap_seconds=max(avg_all / n, rate_gap), gap_min_seconds=max(lo_all / n, rate_gap),
            gap_max_seconds=max(hi_all / n, rate_gap),
            mailbox_gap_seconds=max(avg_all, rate_gap * n), mailbox_gap_min_seconds=max(lo_all, rate_gap * n),
            mailbox_gap_max_seconds=max(hi_all, rate_gap * n),
        )
        if avg_all / n < rate_gap:
            warnings.append(
                f"The safety rate limit of {rate_per_minute}/minute is slower than this delay, so emails go out "
                f"every {rate_gap:g} seconds instead. Raise the rate limit if you want the delay to apply."
            )
        if possible < max_per_day and possible < capacity:
            warnings.append(
                f"With this delay the mailboxes can send about {int(possible):,} emails in the daily window, "
                f"below your {max_per_day:,} a day. Shorten the delay, widen the window or add mailboxes."
            )
        elif capacity < max_per_day:
            warnings.append(
                f"The selected mailboxes allow {capacity:,} emails today in total, less than the {max_per_day:,} you asked for."
            )
        if possible > max_per_day * 1.15 and out["gap_seconds"]:
            hours = max_per_day * out["gap_seconds"] / 3600
            out["hours_to_finish_day"] = round(hours, 1)
            warnings.append(
                f"With this delay the daily maximum of {max_per_day:,} is reached about {hours:.1f} hours into the "
                f"window; sending then stops until the next day."
            )
    out["expected_per_day"] = int(expected)
    out["per_mailbox_per_day"] = int(round(expected / n))
    return out
