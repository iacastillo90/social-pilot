# Pruebas de la lógica pura del firmware en la PC (sin ESP-IDF).
CFLAGS ?= -std=c11 -Wall -Wextra -Werror -O1 -fsanitize=address,undefined
all: test
SRCS := ../../main/proto.c ../../main/reminders.c ../../main/face.c
HDRS := ../../main/proto.h ../../main/reminders.h ../../main/face.h
test_proto: test_proto.c $(SRCS) $(HDRS)
	$(CC) $(CFLAGS) -o $@ test_proto.c $(SRCS) -lm
test: test_proto
	./test_proto
clean:
	rm -f test_proto
.PHONY: all test clean
