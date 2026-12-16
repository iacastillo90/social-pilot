# Pruebas de la lógica pura del firmware en la PC (sin ESP-IDF).
CFLAGS ?= -std=c11 -Wall -Wextra -Werror -O1 -fsanitize=address,undefined
all: test
test_proto: test_proto.c ../../main/proto.c ../../main/proto.h
	$(CC) $(CFLAGS) -o $@ test_proto.c ../../main/proto.c -lm
test: test_proto
	./test_proto
clean:
	rm -f test_proto
.PHONY: all test clean
