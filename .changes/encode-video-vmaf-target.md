---
type: new
---
Encode video can aim at a VMAF score instead of a fixed quality: choose **vmaf** as the rate control and set a target (95 by default). Before each encode it tries a few quality settings on short samples of the file and encodes with the one that gives the smallest file still reaching the score. When no setting it tries reaches the score, it encodes at the best one tried and the job shows a warning. The job shows "Finding the quality setting" while it searches, and the job page shows the setting it chose.
