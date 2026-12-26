# Pruebas de la lógica pura del firmware en la PC (sin ESP-IDF).
CFLAGS ?= -std=c11 -Wall -Wextra -Werror -O1 -fsanitize=address,undefined
all: test
SRCS := ../../main/proto.c ../../main/reminders.c ../../main/face.c
HDRS := ../../main/proto.h ../../main/reminders.h ../../main/face.h
test_proto: test_proto.c $(SRCS) $(HDRS)
	$(CC) $(CFLAGS) -o $@ test_proto.c $(SRCS) -lm
test_play_queue: test_play_queue.c ../../main/play_queue.c ../../main/play_queue.h
	$(CC) $(CFLAGS) -pthread -o $@ test_play_queue.c ../../main/play_queue.c
test_conv: test_conv.c ../../main/conv.c ../../main/conv.h ../../main/ui_types.h $(SRCS) $(HDRS)
	$(CC) $(CFLAGS) -o $@ test_conv.c ../../main/conv.c ../../main/proto.c -lm
test: test_proto test_play_queue test_conv
	./test_proto
	./test_play_queue
	./test_conv
clean:
	rm -f test_proto test_play_queue test_conv
.PHONY: all test clean
