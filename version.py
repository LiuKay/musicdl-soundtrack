"""Soundtrack CalVer: YY.MM.DD.N, numbered from 1 each day."""

import re
from datetime import date


VERSION = '26.12.31.1'


def version_parts(value):
    """Compare stable calendar releases (2000–2099) and historical 0.x.y tags."""
    tag = str(value).removeprefix('v')
    if re.fullmatch(r'0\.[0-9]+\.[0-9]+', tag):
        return tuple(map(int, tag.split('.')))
    if not re.fullmatch(r'[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[1-9][0-9]*', tag):
        return None
    year, month, day, number = map(int, tag.split('.'))
    try:
        released = date(2000 + year, month, day)
    except ValueError:
        return None
    return released.year, released.month, released.day, number


def next_version(today):
    year, month, day, number = version_parts(VERSION)
    previous = date(year, month, day)
    if today < previous or today.year > 2099:
        raise ValueError('Release date outside the supported range')
    return f'{today:%y.%m.%d}.{number + 1 if today == previous else 1}'


if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    options = parser.add_mutually_exclusive_group()
    options.add_argument('--next', action='store_true', help='suggest the next release using the local date')
    options.add_argument('--check-tag', metavar='TAG', help='verify the release tag before packaging')
    args = parser.parse_args()
    if not version_parts(VERSION) or VERSION.startswith(('v', '0.')):
        parser.error(f'Invalid calendar version: {VERSION}')
    if args.check_tag is not None and args.check_tag != f'v{VERSION}':
        parser.error(f'Expected v{VERSION}, got {args.check_tag!r}')
    try:
        print(next_version(date.today()) if args.next else VERSION)
    except ValueError as exc:
        parser.error(str(exc))
