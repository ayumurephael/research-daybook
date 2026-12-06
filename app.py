"""Research Daybook startup; configuration is also available to local scripts."""
import sys
from daybook import server

if __name__ == "__main__":
    server.main()
else:
    sys.modules[__name__] = server
