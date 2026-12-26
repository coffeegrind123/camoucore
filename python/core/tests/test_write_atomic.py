"""Two threads of one process replacing the same file (camoucore.download.write_atomic)."""

import threading

from camoucore.download import write_atomic


def test_threads_writing_one_file_never_share_a_temporary_one(tmp_path):
    dest = tmp_path / "GeoLite2-City.mmdb"
    contents = [letter * 400_000 for letter in (b"a", b"b")]
    write_atomic(dest, contents[0])
    failed = []

    def write(data):
        try:
            for _ in range(50):
                write_atomic(dest, data)
                assert dest.read_bytes() in contents
        except (OSError, AssertionError) as error:
            failed.append(error)

    threads = [threading.Thread(target=write, args=(data,)) for data in contents]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert not failed
    assert [path.name for path in tmp_path.iterdir()] == [dest.name]
